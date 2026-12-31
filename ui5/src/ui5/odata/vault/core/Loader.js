// Loads what a person or the app wants to have on the device.
sap.ui.define(["./emptyData", "./load"], (emptyData, Load) => {
	"use strict";

	const { ambiguity, checkExpand, load, merge } = Load;

	/**
	 * @typedef {object} Keep  what the app wants to have offline: it is loaded by itself
	 * @property {string} [service]  its address; needed if there are several
	 * @property {string} set
	 * @property {string} [name]
	 * @property {string} [filter]
	 * @property {string} [expand]
	 * @property {string[]} [media]  images and files to load too: "image", or "items/photo" of what is expanded
	 */

	/** The person's filter in addition to the app's */
	const both = (...filters) => filters.filter(Boolean).map((f, _, all) => (all.length > 1 ? `(${f})` : f)).join(" and ");

	class Loader {
		#services;
		#remote;
		#save;
		/** @type {Required<Keep>[]} */
		keeps;

		/**
		 * @param {object} options
		 * @param {Service[]} options.services
		 * @param {Remote} options.remote
		 * @param {Keep[]} options.keep
		 * @param {(service: Service, parts: Parts) => Promise<void>} options.save
		 */
		constructor({ services, remote, keep, save }) {
			this.#services = services;
			this.#remote = remote;
			this.#save = save;
			this.keeps = keep.map((one) => this.#checked(one));
		}

		/** @param {Keep} keep @returns {Required<Keep>} */
		#checked({ service, set, name = set, filter = "", expand = "", media = [] }) {
			const only = this.#services.length === 1 ? this.#services[0] : null;
			const target = service ? this.#serviceAt(service) : only;
			if (!target) throw new Error(`ui5-odata-vault: which service has ${set}? { keep: [{ set, service }] }`);
			checkExpand(expand);
			return { service: target.root, set, name, filter, expand, media };
		}

		#serviceAt(url) {
			return this.#services.find((service) => service.hasAddress(new URL(url, document.baseURI).href));
		}

		/** Loads rows of an entity set and keeps them: see Vault.fetch */
		async fetch(set, { filter, expand, media, name = set, service }) {
			const target = await this.#serviceWith(set, service);
			const keep = this.keeps.find((k) => k.service === target.root && k.name === name && k.set === set);
			const app = keep ?? { filter: "", expand: "", media: [] };
			await this.#fetch(target, { name, set, filter: both(app.filter, filter), expand: expand ?? app.expand,
				media: media ?? app.media, declared: keep && JSON.stringify(keep) });
		}

		/** @param {Service} service @param {Omit<Definition, "fetchedAt">} wanted */
		async #fetch(service, { name, set, filter, expand, media, declared }) {
			checkExpand(expand);
			const definition = { name, set, filter, expand, media, declared, fetchedAt: new Date().toISOString() };
			const { root } = service, data = /** @type {Data} */ (service.data);
			const loaded = await load(this.#remote, { root, data }, definition);
			await this.#save(service, merge(service, data, [loaded]));
		}

		/** What was fetched or declared, again: rows that are gone on the server go here too */
		async loadAll() {
			for (const service of this.#services) await this.loadAgain(service);
			await this.#loadMissing();
		}

		/** @param {Service} service */
		async loadAgain(service) {
			if (!service.definitions.size) return;
			const { root } = service, metadata = await this.#remote.metadata(service);
			const dialect = await this.#remote.dialectOf(root, metadata), data = emptyData(dialect, []);
			data.media = /** @type {Data} */ (service.data).media; // what has not changed is not loaded again
			const fetchedAt = new Date().toISOString();
			const loaded = await Promise.all([...service.definitions.values()]
				.map((definition) => load(this.#remote, { root, data }, { ...definition, fetchedAt })));
			await this.#save(service, { metadata, ...merge(service, { dialect }, loaded) });
		}

		/** What the app wants to keep and is not there yet, or was declared differently then */
		async #loadMissing() {
			for (const keep of this.keeps) {
				const declared = JSON.stringify(keep), service = this.#services.find((s) => s.root === keep.service);
				if (service?.definitions.get(keep.name)?.declared === declared) continue;
				await this.#fetch(await this.#serviceWith(keep.set, keep.service), { ...keep, declared });
			}
		}

		/** The service with an entity set @returns {Promise<Service>} */
		async #serviceWith(set, url) {
			const named = url && this.#serviceAt(url);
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
	}

	return Loader;
});
