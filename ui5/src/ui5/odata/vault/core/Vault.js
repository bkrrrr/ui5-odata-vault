// Keeps chosen OData data (V4 and V2) on the device and answers the app's requests from it when the server
// cannot be reached. Changes made meanwhile are kept too, and sent by sync(). The UI5 model notices nothing: it
// sends its requests, and gets OData back.
//
//   const vault = await Vault.start({ services: ["/odata/v4/orders/"], store });   // before the model exists
//   await vault.fetch("Orders", { filter: "status eq 'open'", expand: "items,customer" });
sap.ui.define([
	"./automatic", "./Changes", "./errors", "./http", "./load", "./LocalAnswer", "./media", "./Remote",
	"./Service", "./batch", "./emptyData", "./state", "./sync/resolve", "./sync/send"
], (
	automatic, Changes, Errors, Http, Load, LocalAnswer, Media, Remote, Service, Batch, emptyData, contentState,
	decide, Send
) => {
	"use strict";

	const { ODataError } = Errors;
	const { OWN_HEADER, wrapHttp } = Http;
	const { ambiguity, checkExpand, load, merge } = Load;
	const { bodyOf } = Media;
	const { isChange } = Batch;
	const { Sync } = Send;

	/**
	 * @typedef {object} Keep  what the app wants to have offline: it is loaded by itself
	 * @property {string} [service]  its address; needed if there are several
	 * @property {string} set
	 * @property {string} [name]
	 * @property {string} [filter]
	 * @property {string} [expand]
	 * @property {string[]} [media]  images and files to load too: "image", or "items/photo" of what is expanded
	 *
	 *
	 * @typedef {object} VaultOptions
	 * @property {string[]} services  the services' addresses, as in the app's manifest
	 * @property {Store | Promise<Store>} store
	 * @property {Models} models  UI5's models: the module ui5/odata/vault/models
	 * @property {"auto" | "local"} [mode]  auto: the stored data only while the server cannot be reached;
	 *   local: always, for what is stored
	 * @property {Keep[]} [keep]  what to have offline
	 * @property {boolean} [automatic]  load what to keep at the start, and send changes once the server can be
	 *   reached. In mode "local" they still wait for a sync. false: nothing without a call
	 * @property {() => Record<string, string> | Promise<Record<string, string>>} [headers]  for the vault's own
	 *   requests, for example an Authorization
	 * @property {any} [scope]  the window
	 */

	const folder = (url) => (url.endsWith("/") ? url : `${url}/`);
	/** The person's filter in addition to the app's */
	const both = (...filters) => filters.filter(Boolean).map((f, _, all) => (all.length > 1 ? `(${f})` : f)).join(" and ");

	/** Whether a request names a key that was made on the device and has another one on the server now */
	function usesOldKey(data, { url, body }) {
		if (!data?.aliases.size) return false;
		const text = `${url} ${typeof body === "string" ? body : ""}`;
		return [...data.aliases].some(([old, now]) => {
			const next = JSON.parse(now), values = JSON.parse(old.slice(old.indexOf("|") + 1));
			const isUsed = (value) => text.includes(String(value)) || text.includes(encodeURIComponent(value));
			return values.some((value, i) => value !== next[i] && isUsed(value));
		});
	}

	class Vault {
		/** @type {Service[]} */
		#services;
		#store;
		#mode;
		#scope;
		#remote;
		/** @type {Required<Keep>[]} */
		#keeps;
		#unwrap = () => {};
		#ready;
		/** @type {Promise<void>} */
		#queue = Promise.resolve();
		#listeners = new Set();
		/** Services whose data is old and about to be loaded again @type {Set<Service>} */
		#stale = new Set();
		#isReachable = true;
		#busy = 0;
		/** @type {ReturnType<typeof automatic> | null} */
		#automatic = null;
		/** @type {VaultState["problem"]} */
		#problem = null;
		#version = 0;

		/** @param {VaultOptions} options */
		constructor({ services, store, models, mode = "auto", keep = [], headers = () => ({}), scope = globalThis }) {
			if (!services?.length) throw new Error("ui5-odata-vault: which services? { services: [\"/odata/v4/orders/\"] }");
			this.#scope = scope;
			this.#store = store;
			this.#mode = mode;
			const base = scope.document?.baseURI ?? scope.location?.href;
			this.#services = services.map((url) => new Service(new URL(folder(url), base).href));
			this.#keeps = keep.map((one) => this.#checkKeep(one, base));
			// before the wrap: the vault's own requests go to the server
			const send = scope.fetch.bind(scope);
			this.#remote = new Remote({ send, headers, models, onReached: (isReached) => this.#reached(isReached) });
		}

		/** @param {Keep} keep @returns {Required<Keep>} */
		#checkKeep({ service, set, name = set, filter = "", expand = "", media = [] }, base) {
			const only = this.#services.length === 1 ? this.#services[0] : null;
			const target = service ? this.#serviceOf(new URL(folder(service), base).href) : only;
			if (!target) throw new Error(`ui5-odata-vault: which service has ${set}? { keep: [{ set, service }] }`);
			checkExpand(expand);
			return { service: target.root, set, name, filter, expand, media };
		}

		/**
		 * Wraps the page's HTTP at once and opens the store; requests wait until it is open.
		 * @param {VaultOptions} options
		 */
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
			for (const service of this.#services) {
				await service.restore(entries, (metadata) => this.#remote.dialectOf(service.root, metadata));
			}
		}

		/** @param {Service} service @param {Parts} parts */
		async #save(service, parts) {
			await service.save(await this.#store, parts);
		}

		// ---------- the app's requests ----------

		#serviceOf(url) {
			return this.#services.find((s) => url.startsWith(s.root) || url === s.root.slice(0, -1)) ?? null;
		}

		get #hasNetwork() {
			return this.#scope.navigator?.onLine !== false;
		}

		#reached(isReachable) {
			if (isReachable === this.#isReachable) return;
			this.#isReachable = isReachable;
			this.#notify();
		}

		/** @type {Handler} */
		async #handle(request, network) {
			const service = /** @type {Service} */ (this.#serviceOf(request.url));
			if (request.headers[OWN_HEADER]) return this.#remote.answerOwn(service, request, network);
			await this.#ready;
			const type = request.body instanceof Blob && request.body.type;
			const asked = { ...request, headers: { ...type && { "content-type": type }, ...request.headers }, body: await bodyOf(request.body) };
			const send = async () => {
				const result = await network();
				this.#reached(!!result);
				return result;
			};
			return isChange(asked) ? this.#change(service, asked, send) : this.#get(service, asked, send);
		}

		async #get(service, request, send) {
			const local = this.#isLocalFirst(service, request) ? await this.#answer(service, request) : null;
			if (local?.isComplete) return local.answer;
			const result = this.#hasNetwork ? await send() : null;
			return result ?? (await this.#answer(service, request)).answer;
		}

		async #change(service, request, send) {
			const queue = (isFinal) => this.#exclusive(() => this.#answer(service, request, isFinal), false);
			const local = this.#isLocalFirst(service, request) ? await queue(false) : null;
			if (local?.isComplete) return local.answer;
			// asked first: a change that gets lost on the way may have arrived, so it could not be queued then
			if (!this.#hasNetwork || !await this.#remote.isThere(service)) return (await queue(true)).answer;
			const result = await send();
			if (result) this.#reload(service);
			return result;
		}

		/** Whether the stored data comes before the server: it knows something the server does not */
		#isLocalFirst({ changes, data }, request) {
			return this.#mode === "local" || changes.list.length > 0 || usesOldKey(data, request);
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

		/** The answer from the stored data */
		async #answer(service, request, isFinal = true) {
			const local = new LocalAnswer(service, isFinal), answer = local.to(request), { isComplete, changes } = local;
			if (changes !== service.changes && (isComplete || isFinal)) {
				await this.#save(service, { changes });
				this.#notify();
			}
			return { answer, isComplete };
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
				await this.#fetch(target, { ...keep, name, set, filter: both(keep?.filter, filter), expand: expand ?? keep?.expand ?? "",
					media: media ?? keep?.media ?? [], declared: keep && JSON.stringify(keep) });
				this.#loaded();
			});
		}

		/** In mode "local" the app shows what is stored: it has to read it again */
		#loaded() {
			if (this.#mode === "local") this.#version++;
		}

		/** @param {Service} service @param {Omit<Definition, "fetchedAt">} wanted */
		async #fetch(service, { name, set, filter, expand, media, declared }) {
			checkExpand(expand);
			const definition = { name, set, filter, expand, media, declared, fetchedAt: new Date().toISOString() };
			const { root } = service, data = /** @type {Data} */ (service.data);
			const loaded = await load(this.#remote, { root, data }, definition);
			await this.#save(service, merge(service, data, [loaded]));
		}

		/** What the app wants to keep and is not there yet, or was declared differently then */
		async #loadMissing() {
			for (const keep of this.#keeps) {
				const declared = JSON.stringify(keep), service = this.#services.find((s) => s.root === keep.service);
				if (service?.definitions.get(keep.name)?.declared === declared) continue;
				await this.#fetch(await this.#serviceWith(keep.set, keep.service), { ...keep, declared });
			}
		}

		/** Loads everything again that was fetched or declared. Rows that are gone on the server go here too. */
		update() {
			return this.#exclusive(async () => {
				await this.#updateAll();
				await this.#loadMissing();
				this.#loaded();
			});
		}

		async #updateAll(services = this.#services) {
			for (const service of services.filter((s) => s.definitions.size)) {
				const { root } = service, metadata = await this.#remote.metadata(service);
				const dialect = await this.#remote.dialectOf(root, metadata), data = emptyData(dialect, []);
				data.media = service.data?.media ?? data.media; // what has not changed is not loaded again
				const fetchedAt = new Date().toISOString();
				const loaded = await Promise.all([...service.definitions.values()]
					.map((definition) => load(this.#remote, { root, data }, { ...definition, fetchedAt })));
				await this.#save(service, { metadata, ...merge(service, { dialect }, loaded) });
			}
		}

		/** The service with an entity set @returns {Promise<Service>} */
		async #serviceWith(set, url) {
			const named = url && this.#serviceOf(new URL(folder(url), this.#services[0].root).href);
			if (url && !named) throw new Error(`ui5-odata-vault: the service ${url} was not named at the start`);
			const candidates = named ? [named] : this.#services;
			for (const service of candidates.filter((s) => !s.metadata)) {
				const metadata = await this.#remote.metadata(service);
				const dialect = await this.#remote.dialectOf(service.root, metadata);
				await this.#save(service, { metadata, data: emptyData(dialect, service.definitions.values()) });
			}
			const found = candidates.filter((s) => s.data?.meta.sets[set]), error = ambiguity(set, found);
			if (error) throw error;
			return found[0];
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
				for (const service of this.#services) {
					if (!service.data) continue;
					const data = emptyData(service.data.dialect, []);
					await this.#save(service, { data, definitions: new Map(), changes: new Changes() });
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
				const sent = await this.#sendAll();
				await this.#updateAll();
				await this.#loadMissing();
				this.#loaded();
				return { sent, open: this.state.pending };
			});
		}

		/** One service that fails does not stop the others */
		async #sendAll() {
			let sent = 0;
			const errors = [];
			for (const service of this.#services.filter((s) => s.changes.list.some((c) => c.state !== "draft"))) {
				try {
					sent += await this.#send(service);
				} catch (error) {
					if (!(error instanceof ODataError)) throw error;
					errors.push(error);
				}
			}
			if (sent) this.#version++;
			if (errors.length) throw errors[0];
			return sent;
		}

		/** @param {Service} service */
		async #send(service) {
			// copies: the app reads on while they are worked on
			const data = /** @type {Data} */ (service.data).copy(), changes = service.changes.copy();
			const save = async () => {
				await this.#save(service, { data: data.copy(), changes: changes.copy() });
				this.#notify();
			};
			const server = await this.#remote.connect(service);
			try {
				return await new Sync({ data, changes }, server, save).run();
			} finally {
				server.close();
			}
		}

		/**
		 * Decides about a change the server did not take.
		 * @param {string} id  of state.changes
		 * @param {"mine" | "server"} choice  mine: send it again, over what the server has now; server: drop it
		 */
		resolve(id, choice) {
			return this.#exclusive(async () => {
				const at = id.lastIndexOf("|"), service = this.#services.find((s) => s.root === id.slice(0, at));
				const number = Number(id.slice(at + 1)), changes = service?.changes.copy();
				const change = changes?.list.find((c) => c.id === number);
				if (!service?.data || !changes || !change) throw new Error(`ui5-odata-vault: there is no change ${id}`);
				const data = service.data.copy();
				decide({ data, changes }, change, choice);
				await this.#save(service, { data, changes });
				this.#version++;
			});
		}

		// ---------- one after the other ----------

		/**
		 * One after the other, also among several windows, and on what is stored now.
		 * @template T
		 * @param {() => Promise<T>} work
		 * @param {boolean} [isShown]  whether the state says that the vault is busy meanwhile
		 * @returns {Promise<T>}
		 */
		#exclusive(work, isShown = true) {
			const alone = async () => {
				await this.#ready;
				const store = await this.#store;
				const current = async () => {
					if (await store.isStale?.()) await this.#read();
					return work();
				};
				return store.exclusive ? store.exclusive(current) : current();
			};
			const result = this.#queue.then(isShown ? () => this.#showBusy(alone) : alone);
			this.#queue = result.then(() => {}, () => {});
			return result;
		}

		async #showBusy(work) {
			this.#busy++;
			this.#notify();
			try {
				const done = await work();
				this.#problem = null;
				return done;
			} catch (error) {
				this.#problem = { status: error.status ?? -1, message: error.message };
				throw error;
			} finally {
				this.#busy--;
				this.#notify();
			}
		}

		// ---------- the state ----------

		/** @returns {VaultState} */
		get state() {
			return {
				online: this.#hasNetwork && this.#isReachable, busy: this.#busy > 0,
				problem: this.#problem, version: this.#version, ...contentState(this.#services, this.#keeps)
			};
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

	return Vault;
});
