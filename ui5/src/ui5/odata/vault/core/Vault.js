// Keeps chosen OData data (V4 and V2) on the device and answers the app's requests from it when the server
// cannot be reached. Changes made meanwhile are kept too, and sent by sync(). The UI5 model notices nothing: it
// sends its requests, and gets OData back.
//
//   const vault = await Vault.start({ services: ["/odata/v4/orders/"], store });   // before the model exists
//   await vault.fetch("Orders", { filter: "status eq 'open'", expand: "items,customer" });
sap.ui.define([
	"./AppRequests", "./automatic", "./Changes", "./emptyData", "./errors", "./headers", "./http", "./Loader", "./Remote",
	"./Service", "./state", "./sync/resolve", "./sync/send", "./Turns"
], (
	AppRequests, automatic, Changes, emptyData, Errors, Headers, wrapHttp, Loader, Remote,
	Service, contentState, decide, Send, Turns
) => {
	"use strict";

	const { ODataError } = Errors;
	const { OWN_HEADER } = Headers;
	const { Sync } = Send;

	/**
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
	 */

	class Vault {
		/** @type {Service[]} */
		#services;
		#store;
		#mode;
		#remote;
		#loader;
		#turns;
		#requests;
		#unwrap = () => {};
		#ready;
		#listeners = new Set();
		#isReachable = true;
		/** @type {ReturnType<typeof automatic> | null} */
		#automatic = null;
		#version = 0;

		/** @param {VaultOptions} options */
		constructor({ services, store, models, mode = "auto", keep = [], headers = () => ({}) }) {
			if (!services?.length) throw new Error("ui5-odata-vault: which services? { services: [\"/odata/v4/orders/\"] }");
			this.#store = store;
			this.#mode = mode;
			this.#services = services.map((url) => new Service(new URL(url, document.baseURI).href));
			// before the wrap: the vault's own requests go to the server
			const send = window.fetch.bind(window), onReached = (isReached) => this.#reached(isReached);
			const remote = new Remote({ send, headers, models, onReached });
			const save = (service, parts) => this.#save(service, parts);
			const loader = new Loader({ services: this.#services, remote, keep, save });
			const turns = new Turns({
				open: () => this.#ready.then(() => this.#store), refresh: () => this.#read(), onChange: this.#notify
			});
			this.#requests = new AppRequests({
				remote, turns, isLocal: mode === "local", onReached,
				keep: (service, changes) => save(service, { changes }).then(this.#notify),
				reload: (service) => loader.loadAgain(service)
			});
			this.#remote = remote;
			this.#loader = loader;
			this.#turns = turns;
		}

		/**
		 * Wraps the page's HTTP at once and opens the store; requests wait until it is open.
		 * @param {VaultOptions} options
		 */
		static async start(options) {
			const vault = new Vault(options);
			vault.#ready = vault.#open();
			vault.#unwrap = wrapHttp({
				handles: (url) => !!vault.#serviceOf(url),
				handle: (request, network) => vault.#handle(request, network)
			});
			for (const type of ["online", "offline"]) window.addEventListener(type, vault.#notify);
			try {
				await vault.#ready;
			} catch (error) {
				vault.stop();
				throw error;
			}
			if (options.automatic ?? true) {
				vault.#automatic = automatic(vault, { sends: vault.#mode !== "local" });
				vault.#automatic.start(); // meanwhile the app starts
			}
			return vault;
		}

		/** Puts the page's HTTP back and closes the store. */
		async stop() {
			this.#automatic?.stop();
			this.#unwrap();
			for (const type of ["online", "offline"]) window.removeEventListener(type, this.#notify);
			await this.#turns.last;
			(await Promise.resolve(this.#store).catch(() => null))?.close();
		}

		async #open() {
			const store = await this.#store;
			await this.#read();
			// another window changed the data: this one follows
			store.onWrite?.(() => {
				const { pending } = this.state;
				return this.#turns.take(async () => {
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

		#serviceOf(url) {
			return this.#services.find((service) => service.hasAddress(url));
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
			return this.#requests.answer(service, request, network);
		}

		// ---------- what is stored ----------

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
		fetch(set, options = {}) {
			return this.#turns.take(async () => {
				await this.#loader.fetch(set, options);
				this.#loaded();
			});
		}

		/** Loads everything again that was fetched or declared. Rows that are gone on the server go here too. */
		update() {
			return this.#turns.take(async () => {
				await this.#loader.loadAll();
				this.#loaded();
			});
		}

		/** In mode "local" the app shows what is stored: it has to read it again */
		#loaded() {
			if (this.#mode === "local") this.#version++;
		}

		/**
		 * Removes all stored rows. The services' $metadata stays, so the app still starts offline.
		 * @param {{ force?: boolean }} [options]  force: also changes that are not sent yet
		 */
		reset({ force = false } = {}) {
			return this.#turns.take(async () => {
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
			return this.#turns.take(async () => {
				const sent = await this.#sendAll();
				await this.#loader.loadAll();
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
			return this.#turns.take(async () => {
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

		// ---------- the state ----------

		/** @returns {VaultState} */
		get state() {
			const { isBusy: busy, problem } = this.#turns;
			return {
				online: navigator.onLine && this.#isReachable, busy, problem, version: this.#version,
				...contentState(this.#services, this.#loader.keeps)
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
