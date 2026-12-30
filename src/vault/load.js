// Fetching: the rows of a definition, and their place next to what is stored.

import { ODataError, unsupported } from "./errors.js";
import { each, mediaFields } from "./media.js";
import { parseExpand } from "./options.js";
import { emptyData } from "./Service.js";
import { filePath } from "./sync/path.js";

/**
 * @typedef {import("./Service.js").Definition} Definition
 * @typedef {import("./Remote.js").Remote} Remote
 * @typedef {{ root: string, data: import("./Data.js").Data }} Source  a service, and how it talks
 *
 * @typedef {object} Loaded
 * @property {Definition} definition
 * @property {Map<string, Map<string, { row: Record<string, any>, links: Record<string, string[]> }>>} sets
 *   set → key → row
 * @property {Map<string, import("./media.js").StoredMedia>} media  "set|key" → its files
 */

/** Only $expand inside an $expand: a filter there would leave rows out, and nobody could tell later */
export function checkExpand(text) {
	for (const { name, options } of parseExpand(text)) {
		const other = Object.keys(options).find((o) => o !== "$expand");
		if (other) throw unsupported(`${other} in the $expand of ${name} for a fetch`);
		checkExpand(options.$expand);
	}
}

/** Reads all pages of a list, and of the lists nested in it */
class RowLoader {
	/** @type {Loaded["sets"]} */
	sets = new Map();
	#remote;
	#source;

	/** @param {Remote} remote @param {Source} source */
	constructor(remote, source) {
		this.#remote = remote;
		this.#source = source;
	}

	async pages(set, url) {
		const { root, data } = this.#source, rows = [];
		for (let next = url; next;) {
			const page = data.dialect.page(set, JSON.parse(await this.#remote.text(this.#source, next)));
			rows.push(...page.rows);
			next = page.next && new URL(page.next, root).href;
		}
		return rows;
	}

	/** Puts a row and what is nested in it into their sets. @returns {Promise<string>} its key */
	async take(set, raw) {
		const { data } = this.#source, { navigation } = data.info(set), links = {};
		for (const nav of Object.keys(raw).filter((field) => navigation[field])) {
			links[nav] = await this.#takeNested(set, raw, nav);
		}
		const row = Object.fromEntries(Object.entries(raw)
			.filter(([field]) => !navigation[field] && (!field.includes("@") || field === "@odata.etag")));
		const key = data.keyOf(set, row), rows = this.sets.get(set) ?? new Map();
		this.sets.set(set, rows.set(key, { row, links: { ...rows.get(key)?.links, ...links } }));
		return key;
	}

	async #takeNested(set, raw, nav) {
		const { root, data } = this.#source, target = data.navigation(set, nav).set;
		const more = raw[`${nav}@odata.nextLink`], rest = more ? await this.pages(target, new URL(more, root).href) : [];
		const keys = [];
		for (const child of [raw[nav] ?? [], rest].flat()) keys.push(await this.take(target, child));
		return keys;
	}
}

/** One request for each file, unless the row is still the one it was loaded for */
async function loadMedia(remote, source, wanted, sets) {
	const media = new Map(), { data } = source;
	const files = wanted.flatMap(({ set, field }) => [...sets.get(set) ?? []]
		.map(([key, { row }]) => ({ set, field, row, key })));
	await each(files, async ({ set, field, row, key }) => {
		const id = `${set}|${key}`, etag = row["@odata.etag"], known = data.media.get(id);
		const isSame = etag && known?.etag === etag && field in known.fields;
		const medium = isSame ? known.fields[field] : await remote.file(source, filePath(data, { set, key }, field));
		if (medium !== undefined) media.set(id, { etag, fields: { ...media.get(id)?.fields, [field]: medium } });
	});
	return media;
}

/**
 * All pages of a definition, and the images and files it wants.
 * @param {Remote} remote
 * @param {Source} source
 * @param {Definition} definition
 * @returns {Promise<Loaded>}
 */
export async function load(remote, source, definition) {
	const { set, filter = "", expand } = definition, wanted = mediaFields(source.data, definition);
	const query = Object.entries({ $filter: filter, $expand: expand }).filter(([, value]) => value)
		.map(([name, value]) => `${name}=${encodeURIComponent(value ?? "")}`).join("&");
	const loader = new RowLoader(remote, source);
	const list = await loader.pages(set, `${source.root}${set}${query && `?${query}`}`);
	for (const raw of list) await loader.take(set, raw);
	const drafts = !/\bIsActiveEntity\b/.test(filter) && list.some((raw) => raw.IsActiveEntity === false);
	const { sets } = loader, media = await loadMedia(remote, source, wanted, sets);
	return { definition: { ...definition, drafts }, sets, media };
}

/** The stored rows that other definitions still want */
function keepRows(data, old, isKept) {
	for (const [set, rows] of old?.sets ?? []) {
		if (!data.meta.sets[set]) continue; // the service no longer has it
		for (const [key, stored] of rows) {
			const from = stored.from.filter(isKept);
			if (from.length) data.put(set, key, { ...stored, from });
		}
	}
}

/** @param {import("./Data.js").Data} data @param {Loaded} loaded */
function putRows(data, loaded) {
	const { definition: { name }, sets } = loaded;
	const rows = [...sets].flatMap(([set, own]) => [...own].map(([key, found]) => ({ set, key, ...found })));
	for (const { set, key, row, links } of rows) {
		const known = data.get(set, key);
		data.put(set, key, { row, links: { ...known?.links, ...links }, from: [...known?.from ?? [], name] });
	}
}

/** The files a definition wants, as long as it has their row @param {Loaded["media"]} media */
function putMedia(data, definition, media) {
	const wanted = mediaFields(data, definition).flatMap(({ set, field }) => [...data.sets.get(set) ?? []]
		.filter(([, { from }]) => from.includes(definition.name)).map(([key]) => ({ id: `${set}|${key}`, field })));
	for (const { id, field } of wanted) {
		const files = media.get(id);
		if (!files || !(field in files.fields)) continue;
		const others = data.media.get(id)?.fields;
		data.media.set(id, { etag: files.etag, fields: { ...others, [field]: files.fields[field] } });
	}
}

/**
 * Loaded rows in place of what their definitions had.
 * @param {import("./Service.js").Service} service
 * @param {{ dialect: import("./dialect/v4.js").Dialect }} next
 * @param {Loaded[]} loaded
 * @returns {{ data: import("./Data.js").Data, definitions: Map<string, Definition> }}
 */
export function merge(service, { dialect }, loaded) {
	const media = new Map(loaded.map((l) => [l.definition.name, l.media]));
	const definitions = new Map(service.definitions);
	for (const { definition } of loaded) definitions.set(definition.name, definition);
	const data = emptyData(dialect, definitions.values());
	keepRows(data, service.data, (name) => definitions.has(name) && !media.has(name));
	for (const one of loaded) putRows(data, one);
	for (const definition of definitions.values()) {
		putMedia(data, definition, media.get(definition.name) ?? service.data?.media ?? new Map());
	}
	data.aliases = service.data?.aliases ?? data.aliases;
	return { data, definitions };
}

/** @returns {ODataError | null} why there cannot be one service with the set */
export function ambiguity(set, found) {
	if (found.length > 1) return new ODataError(400, `ui5-odata-vault: several services have ${set}, name one: { service }`);
	return found.length ? null : new ODataError(404, `There is no entity set "${set}"`);
}
