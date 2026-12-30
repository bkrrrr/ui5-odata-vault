import { Changes } from "./changes.js";
import { Data } from "./Data.js";
import { overlay } from "./overlay.js";

/**
 * @typedef {object} Definition  what a fetch loads; update() loads it again
 * @property {string} name
 * @property {string} set
 * @property {string} [filter]
 * @property {string} [expand]
 * @property {string[]} [media]  images and files to load too: "image", or "items/photo" of what is expanded
 * @property {string} [declared]  the Keep it comes from, to notice when the app changes that
 * @property {string} fetchedAt  when, ISO
 * @property {boolean} [drafts]  the server put drafts into the list without being asked for them
 *
 * @typedef {object} Parts  what of a service can be replaced
 * @property {string} [metadata]
 * @property {Data} [data]
 * @property {Map<string, Definition>} [definitions]
 * @property {Changes} [changes]
 *
 * @typedef {import("./store/memory.js").Store} Store
 */

/** No rows yet, but what the definitions say about their sets @param {Iterable<Definition>} definitions */
export function emptyData(dialect, definitions) {
	const data = new Data(dialect);
	for (const { set, filter, drafts } of definitions) {
		data.fetched.add(set);
		if (drafts) data.listsDrafts.add(set);
		if (filter?.trim() === "IsActiveEntity eq false") data.allDrafts.add(set);
		if (!filter) data.complete.add(set);
	}
	return data;
}

/** Files are big: they are only written again when they were loaded again */
const isSameMedia = (a, b) => a.etag === b.etag && Object.keys(a.fields).length === Object.keys(b.fields).length
	&& Object.keys(a.fields).every((f) => a.fields[f] === b.fields[f]);
const isSameUpload = (a, b) => a.kind === "upload" && Object.keys({ ...a, ...b }).every((f) => a[f] === b[f]);

/** Rows and files are never changed in place: the same object is the same row */
const IS_SAME = {
	row: (a, b) => a.stored === b.stored,
	media: (a, b) => isSameMedia(a.media, b.media),
	change: isSameUpload
};

/** One OData service: what is on the device of it, in memory and in the store */
export class Service {
	/** Its $metadata document @type {string | null} */
	metadata = null;
	/** The rows as the server sent them @type {Data | null} */
	data = null;
	/** Made on the device, not sent yet */
	changes = new Changes();
	/** The rows with the changes: what the app gets @type {Data | null} */
	view = null;
	/** @type {Map<string, Definition>} */
	definitions = new Map();
	/** What the store has @type {Map<string, any>} */
	#saved = new Map();

	/** @param {string} root  absolute, ending in "/" */
	constructor(root) {
		this.root = root;
	}

	/** Takes everything from the store's entries @param {(metadata: string) => Promise<any>} dialectOf */
	async restore(entries, dialectOf) {
		const of = (kind) => entries.filter(([key]) => key.startsWith(`${kind}|${this.root}|`)).map(([, value]) => value);
		this.metadata = of("metadata")[0] ?? null;
		this.definitions = new Map(of("fetch").map((definition) => [definition.name, definition]));
		if (!this.metadata) return;
		const aliases = this.data?.aliases, data = emptyData(await dialectOf(this.metadata), this.definitions.values());
		if (aliases) data.aliases = aliases;
		for (const { set, key, stored } of of("row")) data.put(set, key, stored);
		for (const { set, key, media } of of("media")) data.media.set(`${set}|${key}`, media);
		this.data = data;
		this.changes = new Changes(of("change").sort((a, b) => a.id - b.id));
		this.#saved = this.#entries();
		this.view = overlay(data, this.changes);
	}

	/**
	 * Takes new parts: into the store first, all or nothing, then into memory.
	 * @param {Store} store
	 * @param {Parts} parts
	 */
	async save(store, parts) {
		const next = Object.assign(new Service(this.root), { ...this, ...parts }), entries = next.#entries();
		const isSaved = ([key, value]) => {
			const old = this.#saved.get(key);
			return old !== undefined && (old === value || !!IS_SAME[key.slice(0, key.indexOf("|"))]?.(old, value));
		};
		const removed = [...this.#saved.keys()].filter((key) => !entries.has(key));
		await store.write([...entries].filter((entry) => !isSaved(entry)), removed);
		Object.assign(this, parts);
		this.#saved = entries;
		this.view = this.data && overlay(this.data, this.changes);
	}

	/** What the store holds of it: key → value */
	#entries() {
		const { root, data } = this;
		/** @returns {[string, any]} */
		const entry = (kind, id, value) => [`${kind}|${root}|${id}`, value];
		return new Map([
			entry("metadata", "", this.metadata),
			...[...this.definitions].map(([name, definition]) => entry("fetch", name, definition)),
			...[...data?.sets ?? []].flatMap(([set, rows]) => [...rows]
				.map(([key, stored]) => entry("row", `${set}|${key}`, { set, key, stored }))),
			...[...data?.media ?? []].map(([id, media]) => {
				const at = id.indexOf("|");
				return entry("media", id, { set: id.slice(0, at), key: id.slice(at + 1), media });
			}),
			...this.changes.list.map((change) => entry("change", String(change.id), change))
		]);
	}
}
