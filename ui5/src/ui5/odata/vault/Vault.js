// The page's one vault, and its state as a JSON model.
//
//   Vault.start({ component: "my.app" })               in the init module, before the component exists
//   component.setModel(Vault.getModel(), "vault");      {vault>/online}, {vault>/pending}, {vault>/changes} ...
sap.ui.define([
	"./core", "sap/ui/core/Manifest", "sap/ui/model/BindingMode", "sap/ui/model/json/JSONModel"
], (core, Manifest, BindingMode, JSONModel) => {
	"use strict";

	const model = new JSONModel({
		online: true, busy: false, lastFetch: null, sets: [], pending: 0, conflicts: 0, changes: []
	});
	model.setDefaultBindingMode(BindingMode.OneWay);
	let starting = null;

	/** The addresses of all OData V4 data sources in a component's manifest */
	async function servicesOf(component) {
		const manifestUrl = sap.ui.require.toUrl(`${component.replaceAll(".", "/")}/manifest.json`);
		const manifest = await Manifest.load({ manifestUrl, async: true });
		const base = new URL(manifestUrl, document.baseURI); // a relative address is meant from there
		const services = Object.values(manifest.getEntry("/sap.app/dataSources") ?? {})
			.filter(({ type = "OData", settings }) => type === "OData" && settings?.odataVersion?.startsWith("4"))
			.map(({ uri }) => new URL(uri, base).href);
		if (!services.length) {
			throw new Error(`ui5-odata-vault: the manifest of ${component} has no OData V4 data source`);
		}
		return services;
	}

	/** SQLite in a packaged app, IndexedDB in a browser */
	function defaultStore(name) {
		return core.sqlitePlugin() ? core.sqliteStore(name) : core.indexedDbStore(name);
	}

	async function start({ component, services, name = "ui5-odata-vault", store, ...options }) {
		const vault = await core.Vault.start({
			...options, services: services ?? await servicesOf(component), store: store ?? defaultStore(name)
		});
		vault.subscribe((state) => model.setData(state));
		model.setData(vault.state);
		return vault;
	}

	return {
		/**
		 * Start the component when this is done: its requests must find the vault.
		 * @param {object} options  as of the core's Vault.start
		 * @param {string} [options.component]  the app's component: all OData V4 services of its manifest are kept
		 * @param {string[]} [options.services]  or their addresses
		 * @param {string} [options.name]  the database's name, if several apps share an origin
		 * @param {object} [options.store]  default: SQLite in a packaged app that has the plugin, else IndexedDB
		 * @returns {Promise<object>} the vault: fetch, update, reset, sync, resolve, state
		 */
		start(options) {
			if (starting) {
				throw new Error("ui5-odata-vault: already started");
			}
			starting = start(options);
			return starting;
		},

		/** The vault, once it is open. */
		ready() {
			return starting ?? Promise.reject(new Error("ui5-odata-vault: not started, call Vault.start first"));
		},

		/** Its state, read-only. */
		getModel() {
			return model;
		}
	};
});
