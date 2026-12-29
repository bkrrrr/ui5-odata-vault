// Keeps chosen OData V4 data on the device and answers the app's requests from it when the server
// cannot be reached. The UI5 model notices nothing: it sends its requests, and gets OData back.
//
//   const vault = await Vault.start({ services: ["/odata/v4/orders/"], store });   // before the model exists
//   await vault.fetch("Orders", { filter: "status eq 'open'", expand: "items,customer" });

import { parseMetadata } from "../record/metadata.js";
import { batchAnswer, batchRequests } from "./batch.js";
import { Data } from "./Data.js";
import { answer, errorAnswer, read } from "./engine.js";
import { ODataError, notStored, unsupported } from "./errors.js";
import { wrapHttp } from "./http.js";
import { parseExpand } from "./options.js";

const READ_HEADERS = {
	Accept: "application/json;odata.metadata=minimal;IEEE754Compatible=true", "OData-MaxVersion": "4.0", "OData-Version": "4.0"
};
const READING = new Set(["GET", "HEAD"]);

/**
 * @typedef {object} Definition  what a fetch loads; update() loads it again
 * @property {string} name
 * @property {string} set
 * @property {string} [filter]
 * @property {string} [expand]
 * @property {string} fetchedAt  when, ISO
 *
 * @typedef {object} Service
 * @property {string} root  absolute, ending in "/"
 * @property {string | null} metadata  its $metadata document
 * @property {Data | null} data
 * @property {Map<string, Definition>} definitions
 *
 * @typedef {object} VaultState
 * @property {boolean} online  whether the server answered last time (and the device has a network)
 * @property {boolean} busy  fetching or updating
 * @property {string | null} lastFetch  how old the oldest data is, ISO
 * @property {{ service: string, name: string, set: string, filter: string, rows: number, fetchedAt: string }[]} sets
 */

/** Only $expand inside an $expand: a filter there would leave rows out, and nobody could tell later */
function checkExpand(text) {
	for (const { name, options } of parseExpand(text)) {
		const other = Object.keys(options).find((o) => o !== "$expand");
		if (other) throw unsupported(`${other} in the $expand of ${name} for a fetch`);
		checkExpand(options.$expand);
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
	#queue = Promise.resolve();
	#listeners = new Set();
	#reachable = true;
	#busy = 0;

	/**
	 * @param {object} options
	 * @param {string[]} options.services  the V4 services' addresses, as in the app's manifest
	 * @param {import("./store/memory.js").Store | Promise<import("./store/memory.js").Store>} options.store
	 * @param {"auto" | "local"} [options.mode]  auto: the stored data only while the server cannot be reached;
	 *   local: always, for what is stored
	 * @param {() => Record<string, string> | Promise<Record<string, string>>} [options.headers]  for the vault's own
	 *   requests, for example an Authorization
	 * @param {any} [options.scope]  the window
	 */
	constructor({ services, store, mode = "auto", headers = () => ({}), scope = globalThis }) {
		if (!services?.length) throw new Error("ui5-odata-vault: which services? { services: [\"/odata/v4/orders/\"] }");
		const base = scope.document?.baseURI ?? scope.location?.href;
		this.#services = services.map((url) => {
			const { href } = new URL(url.endsWith("/") ? url : `${url}/`, base);
			return { root: href, metadata: null, data: null, definitions: new Map() };
		});
		this.#store = store;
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
		return vault;
	}

	/** Puts the page's HTTP back and closes the store. */
	async stop() {
		this.#unwrap();
		for (const type of ["online", "offline"]) this.#scope.removeEventListener?.(type, this.#notify);
		await this.#queue;
		(await Promise.resolve(this.#store).catch(() => null))?.close();
	}

	async #open() {
		const entries = await (await this.#store).all();
		const of = (kind, root) => entries.filter(([key]) => key.startsWith(`${kind}|${root}|`));
		for (const service of this.#services) {
			service.metadata = of("metadata", service.root)[0]?.[1] ?? null;
			for (const [, definition] of of("fetch", service.root)) service.definitions.set(definition.name, definition);
			if (!service.metadata) continue;
			service.data = this.#newData(service.metadata, service.definitions);
			for (const [, { set, key, ...stored }] of of("row", service.root)) service.data.put(set, key, stored);
		}
	}

	#newData(metadata, definitions) {
		const data = new Data(parseMetadata(metadata));
		if (data.meta.version !== "4.0") throw unsupported("an OData V2 service");
		for (const { set, filter } of definitions.values()) {
			data.fetched.add(set);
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
	async #handle(request, network) {
		await this.#ready;
		const service = this.#serviceOf(request.url);
		const send = async () => {
			const result = await network();
			this.#reached(!!result);
			return result;
		};
		if (this.#mode === "local" && this.#hasNetwork) {
			const local = this.#answer(service, request);
			if (local.complete) return local.answer;
			const result = await send();
			// what was changed on the server is old here now
			if (result && !READING.has(request.method) && local.changes) await this.update().catch(() => {});
			return result ?? local.answer;
		}
		if (this.#hasNetwork) {
			const result = await send();
			if (result) return result;
		}
		return this.#answer(service, request).answer;
	}

	/**
	 * The answer from the stored data.
	 * @returns {{ answer: import("./engine.js").Answer, complete: boolean, changes: boolean }}  complete: nothing in it
	 *   needs the server; changes: it wants to change data
	 */
	#answer(service, { method, url, headers, body }) {
		const path = url.slice(service.root.length);
		const results = { complete: true, changes: false };
		const one = (verb, relative) => {
			try {
				if (!READING.has(verb)) {
					results.changes = true;
					throw unsupported("changing data");
				}
				if (!service.data) throw notStored(service.root);
				return read(service.data, relative);
			} catch (error) {
				results.complete = false;
				return errorAnswer(error);
			}
		};
		const relative = (partUrl) => {
			const { href } = new URL(partUrl, service.root);
			return href.startsWith(service.root) ? href.slice(service.root.length) : partUrl;
		};
		if (path.split("?")[0] === "$metadata" && service.metadata) {
			const xml = { "Content-Type": "application/xml", "OData-Version": "4.0" };
			return { answer: { status: 200, headers: xml, body: service.metadata }, ...results };
		}
		// a security token (HEAD on the service): none needed here, and the next online request gets a new one
		if (method === "HEAD") return { answer: answer(200, null), ...results };
		if (path.split("?")[0] !== "$batch") return { answer: one(method, path), ...results };
		const answers = batchRequests(headers["content-type"], body).map((part) => (Array.isArray(part)
			? part.map((p) => one(p.method, relative(p.url)))[0] // a change set fails as a whole
			: one(part.method, relative(part.url))));
		return { answer: batchAnswer(answers), ...results };
	}

	// ---------- fetching ----------

	/**
	 * Loads an entity set's rows and keeps them. The same name again replaces what it had loaded.
	 * @param {string} set
	 * @param {object} [options]
	 * @param {string} [options.filter]  OData $filter
	 * @param {string} [options.expand]  OData $expand: rows of other sets to keep with them
	 * @param {string} [options.name]  to keep several selections of one set (default: the set)
	 * @param {string} [options.service]  its address, if several services have the set
	 */
	fetch(set, { filter = "", expand = "", name = set, service } = {}) {
		return this.#exclusive(async () => {
			checkExpand(expand);
			const target = await this.#serviceWith(set, service);
			const definition = { name, set, filter, expand, fetchedAt: new Date().toISOString() };
			const loaded = await this.#load(target, definition);
			await this.#keep(target, target.metadata, [[definition, loaded]]);
		});
	}

	/** Loads everything again that was fetched. Rows that are gone on the server go here too. */
	update() {
		return this.#exclusive(async () => {
			for (const service of this.#services.filter((s) => s.definitions.size)) {
				const metadata = await this.#text(`${service.root}$metadata`);
				const next = { ...service, metadata, data: this.#newData(metadata, new Map()) };
				const fetchedAt = new Date().toISOString();
				const loaded = await Promise.all([...service.definitions.values()].map(async (old) => {
					const definition = { ...old, fetchedAt };
					return /** @type {const} */ ([definition, await this.#load(next, definition)]);
				}));
				await this.#keep(service, metadata, loaded);
			}
		});
	}

	/** Removes all stored rows. The services' $metadata stays, so the app still starts offline. */
	reset() {
		return this.#exclusive(async () => {
			for (const service of this.#services.filter((s) => s.data)) {
				service.definitions = new Map();
				await this.#keep(service, service.metadata, []);
			}
		});
	}

	/** One after the other, and the state says "busy" meanwhile */
	#exclusive(work) {
		const run = async () => {
			await this.#ready;
			this.#busy++;
			this.#notify();
			try {
				return await work();
			} finally {
				this.#busy--;
				this.#notify();
			}
		};
		const result = this.#queue.then(run);
		this.#queue = result.catch(() => {});
		return result;
	}

	async #serviceWith(set, url) {
		const candidates = url ? [this.#serviceOf(new URL(url.endsWith("/") ? url : `${url}/`, this.#services[0].root).href)]
			: this.#services;
		if (!candidates[0]) throw new Error(`ui5-odata-vault: the service ${url} was not named at the start`);
		const found = [];
		for (const service of candidates) {
			if (!service.metadata) {
				const metadata = await this.#text(`${service.root}$metadata`);
				const data = this.#newData(metadata, service.definitions);
				await (await this.#store).write([[`metadata|${service.root}|`, metadata]], []);
				Object.assign(service, { metadata, data });
			}
			if (service.data.meta.sets[set]) found.push(service);
		}
		if (found.length > 1) throw new Error(`ui5-odata-vault: several services have ${set}, name one: { service }`);
		if (!found.length) throw new ODataError(404, `There is no entity set "${set}"`);
		return found[0];
	}

	async #text(url) {
		const accept = url.endsWith("$metadata") ? { Accept: "application/xml" } : {};
		const headers = { ...READ_HEADERS, ...accept, ...await this.#headers() };
		let response;
		try {
			response = await this.#send(url, { headers, credentials: "include" });
		} catch (error) {
			this.#reached(false);
			throw new ODataError(0, `The server cannot be reached (${error.message})`);
		}
		this.#reached(true);
		const text = await response.text();
		if (response.ok) return text;
		let message = response.statusText;
		try {
			message = JSON.parse(text).error.message;
		} catch { /* no OData error: the status has to do */ }
		throw new ODataError(response.status, message || `HTTP ${response.status}`);
	}

	/**
	 * All pages of a definition.
	 * @returns {Promise<Map<string, Map<string, { row: object, links: Record<string, string[]> }>>>}  set → key → row
	 */
	async #load({ root, data }, /** @type {Definition} */ { set, filter, expand }) {
		const loaded = new Map();
		const pages = async (url) => {
			const rows = [];
			for (let next = url; next;) {
				const page = JSON.parse(await this.#text(next));
				rows.push(...page.value);
				next = page["@odata.nextLink"] ? new URL(page["@odata.nextLink"], root).href : null;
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
					if (more) children.push(...await pages(new URL(more, root).href));
					const target = data.navigation(owner, field).set;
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
		for (const raw of await pages(`${root}${set}${query ? `?${query}` : ""}`)) await take(set, raw);
		return loaded;
	}

	/** Puts loaded rows in place of what these definitions had, in the store and then in memory. */
	async #keep(service, metadata, loaded) {
		const definitions = new Map(service.definitions);
		for (const [definition] of loaded) definitions.set(definition.name, definition);
		const data = this.#newData(metadata, definitions);
		const replaced = new Set(loaded.map(([definition]) => definition.name));
		for (const [set, rows] of service.data?.sets ?? []) {
			if (!data.meta.sets[set]) continue; // the service no longer has it
			for (const [key, stored] of rows) {
				const from = stored.from.filter((name) => definitions.has(name) && !replaced.has(name));
				if (from.length) data.put(set, key, { ...stored, from });
			}
		}
		for (const [{ name }, sets] of loaded) {
			for (const [set, rows] of sets) {
				for (const [key, { row, links }] of rows) {
					const known = data.get(set, key);
					const from = [...known?.from ?? [], name];
					data.put(set, key, { row, links: { ...known?.links, ...links }, from });
				}
			}
		}
		const { root } = service;
		const entriesOf = (d, defs) => {
			const entries = new Map();
			for (const [name, definition] of defs) entries.set(`fetch|${root}|${name}`, definition);
			for (const [set, rows] of d?.sets ?? []) {
				for (const [key, stored] of rows) entries.set(`row|${root}|${set}|${key}`, { set, key, ...stored });
			}
			return entries;
		};
		const before = entriesOf(service.data, service.definitions), after = entriesOf(data, definitions);
		await (await this.#store).write([[`metadata|${root}|`, metadata], ...after],
			[...before.keys()].filter((key) => !after.has(key)));
		Object.assign(service, { metadata, data, definitions });
	}

	// ---------- the state ----------

	/** @returns {VaultState} */
	get state() {
		const sets = this.#services.flatMap(({ root, data, definitions }) => [...definitions.values()].map((d) => ({
			service: root, name: d.name, set: d.set, filter: d.filter, fetchedAt: d.fetchedAt,
			rows: [...data.sets.get(d.set)?.values() ?? []].filter((s) => s.from.includes(d.name)).length
		})));
		return {
			online: this.#hasNetwork && this.#reachable, busy: this.#busy > 0,
			lastFetch: sets.map((s) => s.fetchedAt).sort()[0] ?? null, sets
		};
	}

	/** The fields of an entity set that a person can filter by: name, Edm type and label. */
	async fields(set, service) {
		const { data } = await this.#serviceWith(set, service);
		const { properties, labels } = data.info(set);
		return Object.entries(properties).filter(([, type]) => type?.startsWith("Edm."))
			.map(([name, type]) => ({ name, type, label: labels[name] ?? name }));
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
