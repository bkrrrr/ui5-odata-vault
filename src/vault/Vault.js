// Keeps chosen OData data (V4 and V2) on the device and answers the app's requests from it when the server
// cannot be reached. Changes made meanwhile are kept too, and sent by sync(). The UI5 model notices nothing: it
// sends its requests, and gets OData back.
//
//   const vault = await Vault.start({ services: ["/odata/v4/orders/"], store });   // before the model exists
//   await vault.fetch("Orders", { filter: "status eq 'open'", expand: "items,customer" });

import { automatic } from "./automatic.js";
import { batchAnswer, batchRequests } from "./batch.js";
import { Changes, write } from "./changes.js";
import { Data } from "./Data.js";
import { savedKey } from "./drafts.js";
import { answer, errorAnswer, read } from "./engine.js";
import { v2 } from "./dialect/v2.js";
import { v4 } from "./dialect/v4.js";
import { ODataError, notStored, unsupported } from "./errors.js";
import { OWN_HEADER, wrapHttp } from "./http.js";
import { bodyOf, describe, each, fromBase64, mediaFields, toBase64 } from "./media.js";
import { fromV2, fromV4 } from "./metadata.js";
import { parseExpand } from "./options.js";
import { filePath } from "./sync/path.js";
import { Sync, isVisible } from "./sync/send.js";

const READING = new Set(["GET", "HEAD"]);
const ROW_HEADERS = { "Content-Type": "application/json", "OData-Version": "4.0" };
const METADATA_HEADERS = { "Content-Type": "application/xml", "OData-Version": "4.0" };
/** How long a server may take to say that it is there, in milliseconds */
const REACH_TIMEOUT = 5000;
/** The server or the way to it has a problem, not the change: try again later */
const LATER = new Set([401, 408, 429, 502, 503, 504]);
/** The requests as a whole were refused because of what is in them: wrong, or too big */
const OF_CHANGE = new Set([400, 413]);
let vaults = 0;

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
 * @typedef {object} Keep  what the app wants to have offline: it is loaded by itself
 * @property {string} [service]  its address; needed if there are several
 * @property {string} set
 * @property {string} [name]
 * @property {string} [filter]
 * @property {string} [expand]
 * @property {string[]} [media]  images and files to load too: "image", or "items/photo" of what is expanded
 *
 * @typedef {object} Models
 * @property {(options: { serviceUrl: string, version: string, headers: Record<string, string> }) => Promise<any>}
 *   requestMetadata  a service's metadata, as UI5 has it
 * @property {(options: { serviceUrl: string, version: string, headers: Record<string, string> }) => Connection} connect
 * @property {(value: any, type: string, version: string) => string} formatLiteral  a key's value in a URL
 *
 * @typedef {object} Connection  one of UI5's models, to send changes
 * @property {(requests: import("./sync/requests.js").ChangeRequest[], headers: Record<string, string>) =>
 *   Promise<{ rows?: any[], error?: Failure, failure?: Failure }>} send  error: of a change; failure: of all, before
 *   the service looked at them
 * @property {() => void} close
 *
 * @typedef {import("./sync/send.js").Failure} Failure
 *
 * @typedef {object} Service
 * @property {string} root  absolute, ending in "/"
 * @property {string | null} metadata  its $metadata document
 * @property {Data | null} data  the rows as the server sent them
 * @property {Changes} changes  made on the device, not sent yet
 * @property {Data | null} view  the rows with the changes: what the app gets
 * @property {Map<string, any>} saved  what the store has
 * @property {string | null} token  the security token (CSRF)
 * @property {Map<string, Definition>} definitions
 *
 * @typedef {object} VaultState
 * @property {boolean} online  whether the server answered last time (and the device has a network)
 * @property {boolean} busy  fetching, updating or sending
 * @property {string | null} lastFetch  how old the oldest data is, ISO
 * @property {SetInfo[]} sets  what is on the device, or should be
 * @property {{ status: number, message: string } | null} problem  why the last fetch, update or sync failed
 * @property {number} version  goes up when the app shows old data: refresh its models
 * @property {number} pending  changes that are not sent yet, all services together
 * @property {number} conflicts  how many of them need a decision
 * @property {ChangeInfo[]} changes
 * @property {number} drafts  records that are being edited on the device: not sent until the person saves them
 *
 * @typedef {object} SetInfo
 * @property {string} service
 * @property {string} name
 * @property {string} set
 * @property {string} filter
 * @property {string} expand
 * @property {string} with  the set it came with ($expand); empty: it was fetched itself
 * @property {number} rows
 * @property {string | null} fetchedAt  null: not loaded yet
 * @property {number} pending  changes of this set that are not sent yet
 * @property {number} conflicts  how many of them need a decision
 *
 * @typedef {object} ChangeInfo
 * @property {string} id  for resolve()
 * @property {string} service
 * @property {string} set
 * @property {string} key
 * @property {string} title  its first text, to recognize it by
 * @property {"create" | "update" | "delete" | "activate" | "upload"} kind  activate: a draft on the server is saved;
 *   upload: an image or file
 * @property {string} state  pending, or: conflict (changed on the server too), rejected (the server said no),
 *   unclear (the connection broke, it may have arrived)
 * @property {string} message
 * @property {boolean} deleted  a conflict with a row that is no longer on the server
 * @property {{ name: string, label: string, mine: any, server: any }[]} fields  what was changed
 */

/** Only $expand inside an $expand: a filter there would leave rows out, and nobody could tell later */
function checkExpand(text) {
	for (const { name, options } of parseExpand(text)) {
		const other = Object.keys(options).find((o) => o !== "$expand");
		if (other) throw unsupported(`${other} in the $expand of ${name} for a fetch`);
		checkExpand(options.$expand);
	}
}

/** Files are big: they are only written again when they were loaded again */
const isSameMedia = (a, b) => a.etag === b.etag && Object.keys(a.fields).length === Object.keys(b.fields).length
	&& Object.keys(a.fields).every((f) => a.fields[f] === b.fields[f]);
/** @param {import("./changes.js").Change} a @param {import("./changes.js").Change} b */
const isSameUpload = (a, b) => a.kind === "upload" && Object.keys({ ...a, ...b }).every((f) => a[f] === b[f]);

const later = ({ status, message }) => (
	new ODataError(status, status ? message : `The server cannot be reached (${message})`));

/** What the service says in an error @param {string} text  its answer */
function messageOf(text) {
	try {
		const { message } = JSON.parse(text).error;
		return message.value ?? message; // V2 has it with a language
	} catch {
		return null;
	}
}

export class Vault {
	/** @type {Service[]} */
	#services;
	#store;
	#mode;
	#headers;
	#scope;
	#send;
	#unwrap = () => {};
	#ready;
	/** @type {Promise<void>} */
	#queue = Promise.resolve();
	#listeners = new Set();
	#reachable = true;
	/** @type {Set<Service>} */
	#stale = new Set();
	#busy = 0;
	/** The $metadata that UI5's model is about to read, by the service's root */
	#documents = new Map();
	/** The rows that UI5's model is about to change, by address: as they are stored, with the version they had */
	#rows = new Map();
	/** @type {Required<Keep>[]} */
	#keeps;
	/** @type {ReturnType<typeof automatic> | null} */
	#automatic = null;
	/** @type {VaultState["problem"]} */
	#problem = null;
	#version = 0;
	#models;
	#ownHeaders = { [OWN_HEADER]: String(++vaults) };
	/** By service root and $metadata text @type {Map<string, import("./metadata.js").ServiceInfo>} */
	#infos = new Map();

	/**
	 * @param {object} options
	 * @param {string[]} options.services  the services' addresses, as in the app's manifest
	 * @param {import("./store/memory.js").Store | Promise<import("./store/memory.js").Store>} options.store
	 * @param {"auto" | "local"} [options.mode]  auto: the stored data only while the server cannot be reached;
	 *   local: always, for what is stored
	 * @param {Keep[]} [options.keep]  what to have offline
	 * @param {boolean} [options.automatic]  load what to keep at the start, and send changes once the server can be
	 *   reached. In mode "local" they still wait for a sync. false: nothing without a call
	 * @param {() => Record<string, string> | Promise<Record<string, string>>} [options.headers]  for the vault's own
	 *   requests, for example an Authorization
	 * @param {any} [options.scope]  the window
	 * @param {Models} options.models  UI5's models: the module ui5/odata/vault/models
	 */
	constructor({ services, store, models, mode = "auto", keep = [], headers = () => ({}), scope = globalThis }) {
		if (!services?.length) throw new Error("ui5-odata-vault: which services? { services: [\"/odata/v4/orders/\"] }");
		const base = scope.document?.baseURI ?? scope.location?.href;
		this.#services = services.map((url) => {
			const { href } = new URL(url.endsWith("/") ? url : `${url}/`, base);
			return {
				root: href, metadata: null, data: null, view: null, changes: new Changes(), definitions: new Map(),
				saved: new Map(), token: null
			};
		});
		this.#keeps = keep.map(({ service, set, name = set, filter = "", expand = "", media = [] }) => {
			const target = service ? this.#serviceOf(new URL(service.endsWith("/") ? service : `${service}/`, base).href)
				: this.#services.length === 1 && this.#services[0];
			if (!target) throw new Error(`ui5-odata-vault: which service has ${set}? { keep: [{ set, service }] }`);
			checkExpand(expand);
			return { service: target.root, set, name, filter, expand, media };
		});
		this.#store = store;
		this.#models = models;
		this.#mode = mode;
		this.#headers = headers;
		this.#scope = scope;
		this.#send = scope.fetch.bind(scope); // before the wrap: the vault's own requests go to the server
	}

	/** Wraps the page's HTTP at once and opens the store; requests wait until it is open. */
	static async start(options) {
		const vault = new Vault(options);
		vault.#ready = vault.#open();
		vault.#unwrap = wrapHttp(vault.#scope, {
			handles: (url) => !!vault.#serviceOf(url),
			handle: (request, network) => vault.#handle(request, network)
		});
		for (const type of ["online", "offline"]) vault.#scope.addEventListener?.(type, vault.#notify);
		try {
			await vault.#ready;
		} catch (error) {
			vault.stop();
			throw error;
		}
		if (options.automatic ?? true) {
			vault.#automatic = automatic(vault, { scope: vault.#scope, sends: vault.#mode !== "local" });
			vault.#automatic.start(); // meanwhile the app starts
		}
		return vault;
	}

	/** Puts the page's HTTP back and closes the store. */
	async stop() {
		this.#automatic?.stop();
		this.#unwrap();
		for (const type of ["online", "offline"]) this.#scope.removeEventListener?.(type, this.#notify);
		await this.#queue;
		(await Promise.resolve(this.#store).catch(() => null))?.close();
	}

	async #open() {
		const store = await this.#store;
		await this.#read();
		// another window changed the data: this one follows
		store.onWrite?.(() => {
			const { pending } = this.state;
			return this.#exclusive(async () => {
				if (this.#mode === "local" || pending || this.state.pending) this.#version++;
				this.#notify();
			}, false).catch(() => {});
		});
	}

	/** Takes everything from the store */
	async #read() {
		const entries = await (await this.#store).all();
		const of = (kind, root) => entries.filter(([key]) => key.startsWith(`${kind}|${root}|`));
		for (const service of this.#services) {
			service.metadata = of("metadata", service.root)[0]?.[1] ?? null;
			service.definitions = new Map(of("fetch", service.root).map(([, definition]) => [definition.name, definition]));
			if (!service.metadata) continue;
			await this.#readInfo(service.root, service.metadata);
			const { aliases } = service.data ?? {};
			service.data = this.#newData(service, service.metadata, service.definitions);
			if (aliases) service.data.aliases = aliases;
			for (const [, { set, key, stored }] of of("row", service.root)) service.data.put(set, key, stored);
			for (const [, { set, key, media }] of of("media", service.root)) service.data.media.set(`${set}|${key}`, media);
			const changes = of("change", service.root).map(([, change]) => change);
			service.changes = new Changes(changes.sort((a, b) => a.id - b.id));
			service.saved = this.#entriesOf(service);
			service.view = service.changes.over(service.data);
		}
	}

	/** UI5's model reads the document we have: #handle answers its request */
	async #readInfo(root, metadata) {
		const id = `${root}|${metadata}`;
		if (this.#infos.has(id)) return;
		const version = /<(?:\w+:)?Edmx\s[^>]*Version="4/.test(metadata) ? "4.0" : "2.0";
		this.#documents.set(root, metadata);
		const raw = await this.#models.requestMetadata({ serviceUrl: root, version, headers: this.#ownHeaders });
		for (const old of this.#infos.keys()) if (old.startsWith(`${root}|`)) this.#infos.delete(old);
		this.#infos.set(id, version === "4.0" ? fromV4(raw) : fromV2(raw));
	}

	#newData({ root }, metadata, definitions) {
		const meta = this.#infos.get(`${root}|${metadata}`);
		const literal = (value, type) => this.#models.formatLiteral(value, type, meta.version);
		const data = new Data(meta.version === "4.0" ? v4(meta, literal) : v2(meta, root, literal));
		for (const { set, filter, drafts } of definitions.values()) {
			data.fetched.add(set);
			if (drafts) data.listsDrafts.add(set);
			if (filter?.trim() === "IsActiveEntity eq false") data.allDrafts.add(set);
			if (!filter) data.complete.add(set);
		}
		return data;
	}

	// ---------- the app's requests ----------

	#serviceOf(url) {
		return this.#services.find((s) => url.startsWith(s.root) || url === s.root.slice(0, -1)) ?? null;
	}

	get #hasNetwork() {
		return this.#scope.navigator?.onLine !== false;
	}

	#reached(reachable) {
		if (reachable === this.#reachable) return;
		this.#reachable = reachable;
		this.#notify();
	}

	/** @type {import("./http.js").Handler} */
	async #handle({ ...request }, network) {
		if (request.headers[OWN_HEADER]) return this.#answerOwn(request, network);
		await this.#ready;
		if (request.body instanceof Blob && request.body.type) request.headers = { "content-type": request.body.type, ...request.headers };
		request.body = await bodyOf(request.body);
		const service = this.#serviceOf(request.url);
		const send = async () => {
			const result = await network();
			this.#reached(!!result);
			return result;
		};
		const localFirst = this.#localFirst(service, request);
		if (this.#changes(request)) {
			const queue = (final) => this.#exclusive(() => this.#answer(service, request, final), false);
			const local = localFirst ? await queue(false) : null;
			if (local?.complete) return local.answer;
			// asked first: a change that gets lost on the way may have arrived, so it could not be queued then
			if (!await this.#isThere(service)) return (await queue(true)).answer;
			const result = await send();
			if (result) this.#reload(service);
			return result;
		}
		const local = localFirst ? await this.#answer(service, request) : null;
		if (local?.complete) return local.answer;
		const result = this.#hasNetwork ? await send() : null;
		return result ?? (await this.#answer(service, request)).answer;
	}

	/** A request of the vault's own models */
	async #answerOwn({ method, url }, network) {
		const { root } = this.#serviceOf(url), row = method === "GET" && this.#rows.get(decodeURIComponent(url));
		if (url.startsWith(`${root}$metadata`)) return { status: 200, headers: METADATA_HEADERS, body: this.#documents.get(root) };
		if (row) return { status: 200, headers: ROW_HEADERS, body: JSON.stringify(row) };
		const result = await network();
		this.#reached(!!result);
		return result;
	}

	/** Whether the stored data comes before the server: it knows something the server does not */
	#localFirst({ changes, data }, { url, body }) {
		if (this.#mode === "local" || changes.list.length) return true;
		// the app still uses a key that was made on the device
		if (!data?.aliases.size) return false;
		const text = `${url} ${typeof body === "string" ? body : ""}`;
		return [...data.aliases].some(([old, now]) => {
			const next = JSON.parse(now);
			return JSON.parse(old.slice(old.indexOf("|") + 1)).some((v, i) => v !== next[i]
				&& (text.includes(String(v)) || text.includes(encodeURIComponent(v))));
		});
	}

	/** What is stored is old after a change on the server: loads it again, once for changes that come together */
	#reload(service) {
		if (!service.definitions.size || this.#stale.has(service)) return;
		this.#stale.add(service);
		this.#exclusive(() => {
			this.#stale.delete(service);
			return this.#updateAll([service]);
		}).catch(() => {}); // stays old: the next update or a conflict shows it
	}

	/** Whether a request changes data */
	#changes({ method, url, headers, body }) {
		if (READING.has(method)) return false;
		if (!url.split("?")[0].endsWith("/$batch")) return true;
		return batchRequests(headers["content-type"], body).flat().some((part) => !READING.has(part.method));
	}

	/** Whether the server can be reached right now */
	async #isThere(service) {
		if (!this.#hasNetwork) return false;
		const signal = AbortSignal.timeout(REACH_TIMEOUT);
		const options = { method: "HEAD", headers: await this.#headers(), credentials: "include", signal };
		const there = await this.#send(service.root, options).then(() => true, () => false);
		this.#reached(there);
		return there;
	}

	/**
	 * The answer from the stored data. Changes are kept if all of them could be made, or if they cannot go to the
	 * server instead (`final`).
	 * @returns {Promise<{ answer: import("./engine.js").Answer, complete: boolean }>}  complete: nothing in it
	 *   needs the server
	 */
	async #answer(service, { method, url, headers, body }, final = true) {
		const path = url.slice(service.root.length), [resource] = path.split("?");
		if (resource === "$metadata" && service.metadata) {
			return { answer: { status: 200, headers: METADATA_HEADERS, body: service.metadata }, complete: true };
		}
		// a security token (HEAD on the service): none needed here, and the next online request gets a new one
		if (method === "HEAD") return { answer: answer(200, null), complete: true };

		let complete = true, { changes, view } = service;
		const failed = (error) => {
			if (!error.final) complete = false;
			const told = errorAnswer(error);
			return view ? view.dialect.answer(told, { method: "GET", url: "" }) : told;
		};
		const relative = (partUrl) => {
			const { href } = new URL(partUrl, service.root);
			return href.startsWith(service.root) ? href.slice(service.root.length) : partUrl;
		};
		const dialect = view?.dialect;
		/** The engine's request for one of the app's */
		const inner = (part) => {
			if (!view) throw notStored(service.root);
			return dialect.request({ ...part, url: relative(part.url) });
		};
		const readOne = (part) => {
			try {
				const asked = inner(part);
				const found = read(view, asked.url);
				if (typeof found.body !== "string") {
					if (resource === "$batch") throw unsupported(`"${asked.url}" in a $batch`);
					return found;
				}
				return dialect.answer(/** @type {import("./engine.js").Answer} */ (found), asked);
			} catch (error) {
				return failed(error);
			}
		};
		/** All of them or none */
		const writeAll = (parts) => {
			try {
				const draft = changes.copy(), group = draft.nextId;
				const answers = parts.map((part) => {
					const asked = inner(part);
					const done = write(service.data, draft, asked, group, final);
					return { id: part.id, answer: dialect.answer(done, asked) };
				});
				view = draft.over(service.data);
				changes = draft;
				return answers;
			} catch (error) {
				return failed(error);
			}
		};
		let result;
		if (resource === "$batch") {
			result = batchAnswer(batchRequests(headers["content-type"], body).map((part) => {
				if (Array.isArray(part)) return writeAll(part);
				if (READING.has(part.method)) return readOne(part);
				const written = writeAll([part]);
				return Array.isArray(written) ? written[0].answer : written;
			}));
			result = dialect?.batch(result) ?? result;
		} else if (READING.has(method)) result = readOne({ method, url, headers });
		else {
			const written = writeAll([{ method, url, headers, body }]);
			result = Array.isArray(written) ? written[0].answer : written;
		}
		if (changes !== service.changes && (complete || final)) {
			await this.#save(service, { changes });
			this.#notify();
		}
		return { answer: result, complete };
	}

	// ---------- fetching ----------

	/**
	 * Loads an entity set's rows and keeps them. The same name again replaces what it had loaded.
	 * @param {string} set
	 * @param {object} [options]
	 * @param {string} [options.filter]  OData $filter; for what the app declared to keep: in addition to that filter
	 * @param {string} [options.expand]  OData $expand: rows of other sets to keep with them
	 * @param {string[]} [options.media]  images and files to load too: "image", or "items/photo" of what is expanded
	 * @param {string} [options.name]  to keep several selections of one set (default: the set)
	 * @param {string} [options.service]  its address, if several services have the set
	 */
	fetch(set, { filter = "", expand, media, name = set, service } = {}) {
		return this.#exclusive(async () => {
			const target = await this.#serviceWith(set, service);
			const keep = this.#keeps.find((k) => k.service === target.root && k.name === name && k.set === set);
			await this.#fetch(target, {
				name, set, expand: expand ?? keep?.expand ?? "", media: media ?? keep?.media ?? [], declared: keep && JSON.stringify(keep),
				filter: [keep?.filter, filter].filter(Boolean).map((f, _, all) => (all.length > 1 ? `(${f})` : f)).join(" and ")
			});
			if (this.#mode === "local") this.#version++;
		});
	}

	/** @param {Service} service @param {Omit<Definition, "fetchedAt">} wanted */
	async #fetch(service, wanted) {
		checkExpand(wanted.expand);
		const definition = { ...wanted, fetchedAt: new Date().toISOString() };
		const loaded = await this.#load(service, definition);
		await this.#keep(service, service.metadata, [[definition, loaded]]);
	}

	/** What the app wants to keep and is not there yet, or was declared differently then */
	async #loadMissing() {
		for (const { service: root, ...keep } of this.#keeps) {
			const declared = JSON.stringify({ service: root, ...keep });
			const known = this.#services.find((s) => s.root === root)?.definitions.get(keep.name);
			if (known?.declared === declared) continue;
			await this.#fetch(await this.#serviceWith(keep.set, root), { ...keep, declared });
		}
	}

	/** Loads everything again that was fetched or declared. Rows that are gone on the server go here too. */
	update() {
		return this.#exclusive(async () => {
			await this.#updateAll();
			await this.#loadMissing();
			if (this.#mode === "local") this.#version++;
		});
	}

	async #updateAll(services = this.#services) {
		for (const service of services.filter((s) => s.definitions.size)) {
			const metadata = await this.#text(service, `${service.root}$metadata`);
			await this.#readInfo(service.root, metadata);
			const next = { ...service, metadata, data: this.#newData(service, metadata, new Map()) };
			next.data.media = service.data.media; // what has not changed is not loaded again
			const fetchedAt = new Date().toISOString();
			const loaded = await Promise.all([...service.definitions.values()].map(async (old) => {
				const definition = { ...old, fetchedAt };
				return /** @type {const} */ ([definition, await this.#load(next, definition)]);
			}));
			await this.#keep(service, metadata, loaded);
		}
	}

	/**
	 * Removes all stored rows. The services' $metadata stays, so the app still starts offline.
	 * @param {{ force?: boolean }} [options]  force: also changes that are not sent yet
	 */
	reset({ force = false } = {}) {
		return this.#exclusive(async () => {
			const { pending, drafts } = this.state;
			if (pending && !force) throw new ODataError(409, `${pending} changes are not sent yet`);
			if (drafts && !force) throw new ODataError(409, `${drafts} drafts are not saved yet`);
			for (const service of this.#services.filter((s) => s.data)) {
				const definitions = new Map();
				const data = this.#newData(service, service.metadata, definitions);
				await this.#save(service, { data, definitions, changes: new Changes() });
			}
		});
	}

	// ---------- sending the changes ----------

	/**
	 * Sends the changes of all services in their order, then loads everything again. What the server does not take
	 * stays in state.changes, with the reason: see resolve.
	 * @returns {Promise<{ sent: number, open: number }>}  open: changes that are still there
	 */
	sync() {
		return this.#exclusive(async () => {
			let sent = 0;
			const errors = [];
			for (const service of this.#services.filter((s) => s.changes.list.some((c) => c.state !== "draft"))) {
				// copies: the app reads on while they are worked on
				const work = { data: service.data.copy(), changes: service.changes.copy() };
				const server = this.#serverOf(service);
				const save = async () => {
					await this.#save(service, { data: work.data.copy(), changes: work.changes.copy() });
					this.#notify();
				};
				try {
					await this.#fetchToken(service); // before anything is marked as sent
					sent += await new Sync(work, server, save).run();
				} catch (error) {
					if (!(error instanceof ODataError)) throw error;
					errors.push(error); // the other services go on
				} finally {
					server.close();
				}
			}
			if (sent) this.#version++;
			if (errors.length) throw errors[0];
			await this.#updateAll();
			await this.#loadMissing();
			if (this.#mode === "local") this.#version++;
			return { sent, open: this.state.pending };
		});
	}

	/**
	 * Decides about a change the server did not take.
	 * @param {string} id  of state.changes
	 * @param {"mine" | "server"} choice  mine: send it again, over what the server has now; server: drop it
	 */
	resolve(id, choice) {
		return this.#exclusive(async () => {
			const at = id.lastIndexOf("|");
			const service = this.#services.find((s) => s.root === id.slice(0, at));
			const changes = service?.changes.copy();
			const change = changes?.list.find((c) => c.id === Number(id.slice(at + 1)));
			if (!change) throw new Error(`ui5-odata-vault: there is no change ${id}`);
			const data = service.data.copy();
			const { set, key, state, server } = change;
			if (state === "conflict") {
				const known = data.get(set, key);
				if (server && known) {
					const row = { ...known.row, ...server };
					data.put(set, key, { ...known, row, links: data.linksAfter(set, known, row) });
				}
				if (!server) data.remove(set, key);
			}
			if (choice === "server") {
				// without it, the draft is not what the person saved: it stays a draft
				const saves = changes.list.filter((c) => c.rows?.some(([s, k]) => s === set && k === key));
				changes.remove([change, ...change.kind === "upload" ? [] : changes.inside(change), ...saves]);
			} else if (state === "conflict") {
				if (!server) throw new ODataError(409, "It was deleted on the server: only dropping the change is possible");
				Object.assign(change, { state: "pending", etag: server["@odata.etag"], message: undefined });
				delete change.server;
			} else {
				for (const c of changes.list.filter((c) => c.group === change.group)) {
					Object.assign(c, { state: "pending", message: undefined });
				}
			}
			await this.#save(service, { data, changes });
			this.#version++;
		});
	}

	/** @returns {import("./sync/send.js").Server & { close(): void }} */
	#serverOf(service) {
		const { root } = service, { version } = service.data.meta;
		this.#documents.set(root, service.metadata);
		const connection = this.#models.connect({ serviceUrl: root, version, headers: this.#ownHeaders });
		return {
			close: () => connection.close(),
			send: async (requests) => {
				for (const { path, etag, row } of requests) {
					const known = { ...row, ...etag && { "@odata.etag": etag } };
					if (row) this.#rows.set(decodeURIComponent(`${root}${path}`), known);
				}
				const headers = { ...await this.#headers(), ...this.#ownHeaders };
				const { rows, error, failure } = await connection.send(requests, headers);
				this.#rows.clear();
				const refused = failure ?? error;
				const isLater = failure ? !OF_CHANGE.has(failure.status) : LATER.has(error?.status);
				if (refused && isLater) throw later(refused);
				if (refused) return { error: refused };
				return { rows: rows?.map((r, i) => r && service.data.dialect.row(requests[i].set, r)) };
			},
			read: async (path) => {
				const { status, text } = await this.#request(service, path);
				if (status === 404) return null;
				if (status >= 300) throw new ODataError(status, messageOf(text) ?? `HTTP ${status}`);
				return text ? JSON.parse(text) : null;
			},
			file: (path) => this.#loadFile(service, `${root}${path}`),
			putFile: async (path, medium, etag) => {
				const { status, headers, text } = await this.#request(service, path, {
					method: medium ? "PUT" : "DELETE", ...medium && { body: fromBase64(medium.data) },
					headers: { ...medium && { "Content-Type": medium.type }, ...etag && { "If-Match": etag } }
				});
				if (status < 300) return { etag: headers.get("ETag") };
				const error = { status, message: messageOf(text) ?? `HTTP ${status}` };
				if (LATER.has(status)) throw later(error);
				return { error };
			}
		};
	}

	async #fetchToken(service) {
		const response = await this.#raw(service, service.root, { method: "HEAD", headers: { "X-CSRF-Token": "Fetch" } });
		service.token = response.headers.get("X-CSRF-Token");
	}

	/**
	 * One request of the vault's own to a service, with the security token if it changes something.
	 * @param {Service} service
	 * @param {string} path
	 * @param {{ method?: string, headers?: Record<string, string>, body?: string | Uint8Array<ArrayBuffer> }} [options]
	 */
	async #request(service, path, { method = "GET", headers = {}, body } = {}, again = true) {
		const token = method !== "GET" && service.token ? { "X-CSRF-Token": service.token } : {};
		const response = await this.#raw(service, `${service.root}${path}`, { method, body, headers: { ...headers, ...token } });
		if (again && response.status === 403 && /required/i.test(response.headers.get("X-CSRF-Token") ?? "")) {
			await this.#fetchToken(service); // it was too old
			return this.#request(service, path, { method, headers, body }, false);
		}
		return { status: response.status, headers: response.headers, text: await response.text() };
	}

	/**
	 * One after the other, also among several windows, and on what is stored now.
	 * @template T
	 * @param {() => Promise<T>} work
	 * @param {boolean} [busy]  whether the state says so meanwhile
	 * @returns {Promise<T>}
	 */
	#exclusive(work, busy = true) {
		const run = async () => {
			await this.#ready;
			const store = await this.#store;
			const current = async () => {
				if (await store.isStale?.()) await this.#read();
				return work();
			};
			const alone = () => (store.exclusive ? store.exclusive(current) : current());
			if (!busy) return alone();
			this.#busy++;
			this.#notify();
			try {
				const done = await alone();
				this.#problem = null;
				return done;
			} catch (error) {
				this.#problem = { status: error.status ?? -1, message: error.message };
				throw error;
			} finally {
				this.#busy--;
				this.#notify();
			}
		};
		const result = this.#queue.then(run);
		this.#queue = result.then(() => {}, () => {});
		return result;
	}

	async #serviceWith(set, url) {
		const candidates = url ? [this.#serviceOf(new URL(url.endsWith("/") ? url : `${url}/`, this.#services[0].root).href)]
			: this.#services;
		if (!candidates[0]) throw new Error(`ui5-odata-vault: the service ${url} was not named at the start`);
		const found = [];
		for (const service of candidates) {
			if (!service.metadata) {
				const metadata = await this.#text(service, `${service.root}$metadata`);
				await this.#readInfo(service.root, metadata);
				await this.#save(service, { metadata, data: this.#newData(service, metadata, service.definitions) });
			}
			if (service.data.meta.sets[set]) found.push(service);
		}
		if (found.length > 1) throw new Error(`ui5-odata-vault: several services have ${set}, name one: { service }`);
		if (!found.length) throw new ODataError(404, `There is no entity set "${set}"`);
		return found[0];
	}

	/**
	 * A request to the server, past the wrap.
	 * @param {{ data: Data | null }} service
	 * @param {string} url
	 * @param {{ method?: string, headers?: Record<string, string>, body?: string | Uint8Array<ArrayBuffer> }} [options]
	 */
	async #raw({ data }, url, { headers = {}, ...options } = {}) {
		let response;
		try {
			const all = { ...data?.dialect.headers, ...headers, ...await this.#headers() };
			response = await this.#send(url, { ...options, headers: all, credentials: "include" });
		} catch (error) {
			this.#reached(false);
			throw new ODataError(0, `The server cannot be reached (${error.message})`);
		}
		this.#reached(true);
		return response;
	}

	async #text(service, url) {
		const isMetadata = url.endsWith("$metadata");
		const response = await this.#raw(isMetadata ? { data: null } : service, url,
			isMetadata ? { headers: { Accept: "application/xml" } } : {});
		const text = await response.text();
		if (response.ok) return text;
		throw new ODataError(response.status, messageOf(text) || response.statusText || `HTTP ${response.status}`);
	}

	/**
	 * All pages of a definition, and the images and files it wants.
	 * @returns {Promise<{ sets: Map<string, Map<string, { row: object, links: Record<string, string[]> }>>,
	 *   media: Map<string, import("./media.js").StoredMedia> }>}  set → key → row, and "set|key" → its files
	 */
	async #load(service, /** @type {Definition} */ definition) {
		const { set, filter, expand } = definition;
		const { root, data } = service, { dialect } = data;
		const wanted = mediaFields(data, definition);
		const loaded = new Map();
		const pages = async (owner, url) => {
			const rows = [];
			for (let next = url; next;) {
				const page = dialect.page(owner, JSON.parse(await this.#text(service, next)));
				rows.push(...page.rows);
				next = page.next && new URL(page.next, root).href;
			}
			return rows;
		};
		const take = async (owner, raw) => {
			const { navigation } = data.info(owner);
			const row = {}, links = {};
			for (const [field, value] of Object.entries(raw)) {
				const nav = navigation[field];
				if (nav) {
					const more = raw[`${field}@odata.nextLink`];
					const children = [value ?? []].flat();
					const target = data.navigation(owner, field).set;
					if (more) children.push(...await pages(target, new URL(more, root).href));
					links[field] = [];
					for (const child of children) links[field].push(await take(target, child));
				} else if (!field.includes("@") || field === "@odata.etag") {
					row[field] = value;
				}
			}
			const key = data.keyOf(owner, row);
			if (!loaded.has(owner)) loaded.set(owner, new Map());
			const known = loaded.get(owner).get(key);
			loaded.get(owner).set(key, { row, links: { ...known?.links, ...links } });
			return key;
		};
		const query = Object.entries({ $filter: filter, $expand: expand }).filter(([, value]) => value)
			.map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join("&");
		const list = await pages(set, `${root}${set}${query ? `?${query}` : ""}`);
		definition.drafts = !/\bIsActiveEntity\b/.test(filter) && list.some((raw) => raw.IsActiveEntity === false);
		for (const raw of list) await take(set, raw);
		return { sets: loaded, media: await this.#loadMedia(service, wanted, loaded) };
	}

	/** One request for each file, unless the row is still the one it was loaded for. */
	async #loadMedia(service, wanted, loaded) {
		const media = new Map(), { root, data } = service;
		const files = wanted.flatMap(({ set, field }) => [...loaded.get(set) ?? []]
			.map(([key, { row }]) => ({ set, field, row, key })));
		await each(files, async ({ set, field, row, key }) => {
			const id = `${set}|${key}`, path = filePath(data, { set, key }, field);
			const etag = row["@odata.etag"], known = data.media.get(id);
			const isSame = etag && known?.etag === etag && field in known.fields;
			const medium = isSame ? known.fields[field] : await this.#loadFile(service, `${root}${path}`);
			if (medium !== undefined) media.set(id, { etag, fields: { ...media.get(id)?.fields, [field]: medium } });
		});
		return media;
	}

	/** @returns {Promise<import("./media.js").Medium | null | undefined>}  null: there is none; undefined: refused */
	async #loadFile(service, url) {
		const response = await this.#raw(service, url, { headers: { Accept: "*/*" } });
		if (response.status === 204) return null;
		if (!response.ok) { // one broken image must not keep all other data from the device
			console.warn(`ui5-odata-vault: ${url} is not kept: HTTP ${response.status}`);
			return undefined;
		}
		const type = response.headers.get("Content-Type") ?? "application/octet-stream";
		return { type, data: toBase64(new Uint8Array(await response.arrayBuffer())) };
	}

	/** Puts loaded rows in place of what these definitions had, in the store and then in memory. */
	async #keep(service, metadata, loaded) {
		const definitions = new Map(service.definitions);
		for (const [definition] of loaded) definitions.set(definition.name, definition);
		const data = this.#newData(service, metadata, definitions);
		const replaced = new Set(loaded.map(([definition]) => definition.name));
		for (const [set, rows] of service.data?.sets ?? []) {
			if (!data.meta.sets[set]) continue; // the service no longer has it
			for (const [key, stored] of rows) {
				const from = stored.from.filter((name) => definitions.has(name) && !replaced.has(name));
				if (from.length) data.put(set, key, { ...stored, from });
			}
		}
		for (const [{ name }, { sets }] of loaded) {
			for (const [set, rows] of sets) {
				for (const [key, { row, links }] of rows) {
					const known = data.get(set, key);
					const from = [...known?.from ?? [], name];
					data.put(set, key, { row, links: { ...known?.links, ...links }, from });
				}
			}
		}
		// their files: as long as a definition that wants them has the row
		for (const definition of definitions.values()) {
			const now = loaded.find(([{ name }]) => name === definition.name)?.[1].media;
			for (const { set, field } of mediaFields(data, definition)) {
				for (const [key, { from }] of data.sets.get(set) ?? []) {
					const id = `${set}|${key}`, files = (now ?? service.data.media).get(id);
					if (!files || !(field in files.fields) || !from.includes(definition.name)) continue;
					const fields = { ...data.media.get(id)?.fields, [field]: files.fields[field] };
					data.media.set(id, { etag: files.etag, fields });
				}
			}
		}
		data.aliases = service.data?.aliases ?? data.aliases;
		await this.#save(service, { metadata, data, definitions });
	}

	/** What the store holds of a service: key → value */
	#entriesOf({ root, metadata, data, definitions, changes }) {
		const entries = new Map([[`metadata|${root}|`, metadata]]);
		for (const [name, definition] of definitions) entries.set(`fetch|${root}|${name}`, definition);
		for (const [set, rows] of data?.sets ?? []) {
			for (const [key, stored] of rows) entries.set(`row|${root}|${set}|${key}`, { set, key, stored });
		}
		for (const [id, media] of data?.media ?? []) {
			const at = id.indexOf("|");
			entries.set(`media|${root}|${id}`, { set: id.slice(0, at), key: id.slice(at + 1), media });
		}
		for (const change of changes.list) entries.set(`change|${root}|${change.id}`, change);
		return entries;
	}

	/** Takes new parts of a service: into the store first, all or nothing, then into memory. */
	async #save(service, parts) {
		const next = { ...service, ...parts };
		const entries = this.#entriesOf(next);
		// rows and files are never changed in place: the same object is the same row
		const same = (key, value) => {
			const old = service.saved.get(key);
			return old !== undefined && (old === value || (value.stored && old.stored === value.stored)
				|| (key.startsWith("media|") && isSameMedia(old.media, value.media))
				|| (key.startsWith("change|") && isSameUpload(old, value)));
		};
		await (await this.#store).write([...entries].filter(([key, value]) => !same(key, value)),
			[...service.saved.keys()].filter((key) => !entries.has(key)));
		Object.assign(service, parts, { saved: entries, view: next.data && next.changes.over(next.data) });
	}

	// ---------- the state ----------

	/** @returns {VaultState} */
	get state() {
		const all = this.#services.flatMap((service) => service.changes.list);
		const changes = this.#services.flatMap((service) => service.changes.list
			// not a draft, nor one that only leads to a change inside it
			.filter((c) => c.state !== "draft" && isVisible(c))
			.map((change) => this.#changeInfo(service, change)));
		const sets = this.#services.flatMap((service) => this.#setsOf(service)).map((info) => {
			const own = changes.filter((c) => c.service === info.service && c.set === info.set);
			return { ...info, pending: own.length, conflicts: own.filter((c) => c.state !== "pending").length };
		});
		return {
			online: this.#hasNetwork && this.#reachable, busy: this.#busy > 0,
			problem: this.#problem, version: this.#version,
			lastFetch: sets.map((s) => s.fetchedAt).filter(Boolean).sort()[0] ?? null, sets,
			pending: changes.length, conflicts: changes.filter((c) => c.state !== "pending").length, changes,
			drafts: all.filter((c) => c.state === "draft" && !c.parent).length
		};
	}

	/**
	 * What was fetched, what is still to be loaded, and what came with it.
	 * @param {Service} service
	 * @returns {Omit<SetInfo, "pending" | "conflicts">[]}
	 */
	#setsOf({ root, data, definitions }) {
		const missing = this.#keeps.filter((k) => k.service === root && !definitions.has(k.name));
		const own = [...definitions.values(), ...missing].map((d) => ({
			service: root, name: d.name, set: d.set, filter: d.filter ?? "", expand: d.expand ?? "",
			with: "", fetchedAt: /** @type {any} */ (d).fetchedAt ?? null,
			rows: [...data?.sets.get(d.set)?.values() ?? []].filter((s) => s.from.includes(d.name)).length
		}));
		const related = [...data?.sets ?? []].filter(([set, rows]) => rows.size && !own.some((o) => o.set === set))
			.map(([set, rows]) => {
				const from = own.filter((o) => [...rows.values()].some((s) => s.from.includes(o.name)));
				return {
					service: root, name: set, set, filter: "", expand: "", rows: rows.size,
					with: from.map((o) => o.name).join(", "), fetchedAt: from.map((o) => o.fetchedAt).sort()[0] ?? null
				};
			});
		return [...own, ...related];
	}

	/**
	 * @param {Service} service
	 * @param {import("./changes.js").Change} change
	 * @returns {ChangeInfo}
	 */
	#changeInfo({ root, data, view }, change) {
		const { id, set, key, kind, state, message = "", body, before, server } = change;
		const { labels, properties, keys, computed } = data.info(set);
		const row = (view.get(set, key) ?? view.get(set, savedKey(data, { set, key })))?.row ?? before?.row ?? {};
		const text = Object.keys(properties).find((p) => properties[p] === "Edm.String" && row[p]
			&& !keys.includes(p) && !computed.includes(p));
		const shown = JSON.parse(key).join(", ");
		const theirs = server === undefined ? before?.row : server;
		const changed = kind === "upload" ? { [change.field]: change.medium } : body;
		const shownAs = (name, value) => (value && properties[name] === "Edm.Stream" ? describe(value) : value);
		const fields = Object.entries(changed).map(([name, mine]) => ({
			name, label: labels[name] ?? name, mine: shownAs(name, mine), server: shownAs(name, theirs?.[name]) ?? null
		}));
		return { id: `${root}|${id}`, service: root, set, key: shown, title: text ? row[text] : shown, kind, message,
			fields, deleted: server === null, state: state === "sending" ? "pending" : state };
	}

	/** Calls back with the state after each change. @returns {() => void}  ends it */
	subscribe(listener) {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}

	#notify = () => {
		for (const listener of this.#listeners) listener(this.state);
	};
}
