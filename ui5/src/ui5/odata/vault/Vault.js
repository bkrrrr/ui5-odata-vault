// The page's one vault, and its state as a JSON model.
//
//   Vault.start({ component: "my.app" })   in the init module, before the component exists
//   Vault.connect(component);              in its init: {vault>/online}, {vault>/pending}, {vault>/changes} ...
sap.ui.define([
	"./core", "sap/m/MessageToast", "sap/ui/core/Lib", "sap/ui/core/Manifest", "sap/ui/model/BindingMode",
	"sap/ui/model/json/JSONModel"
], (core, MessageToast, Library, Manifest, BindingMode, JSONModel) => {
	"use strict";

	const model = new JSONModel({
		online: true, busy: false, problem: null, version: 0, lastFetch: null, sets: [],
		pending: 0, conflicts: 0, changes: []
	});
	model.setDefaultBindingMode(BindingMode.OneWay);
	let starting = null;
	/** The components whose models show the data */
	const connected = new Set();

	/** All OData data sources in a component's manifest, and what of them to keep (sap.ui5/config) */
	async function fromManifest(component) {
		const manifestUrl = sap.ui.require.toUrl(`${component.replaceAll(".", "/")}/manifest.json`);
		const manifest = await Manifest.load({ manifestUrl, async: true });
		const base = new URL(manifestUrl, document.baseURI); // a relative address is meant from there
		const services = Object.entries(manifest.getEntry("/sap.app/dataSources") ?? {})
			.filter(([, { type = "OData" }]) => type === "OData")
			.map(([name, { uri }]) => [name, new URL(uri, base).href]);
		if (!services.length) {
			throw new Error(`ui5-odata-vault: the manifest of ${component} has no OData data source`);
		}
		const addresses = Object.fromEntries(services);
		const keep = Object.entries(manifest.getEntry("/sap.ui5/config")?.["ui5.odata.vault"]?.keep ?? {}).flatMap(([name, sets]) => {
			if (!addresses[name]) {
				throw new Error(`ui5-odata-vault: ${component} keeps data of "${name}": no OData data source`);
			}
			return Object.entries(sets).map(([set, options]) => ({ ...options, set, service: addresses[name] }));
		});
		return { services: Object.values(addresses), keep };
	}

	/** The app's models read again what they show, but not while someone is changing it */
	function refresh() {
		for (const component of connected) {
			const models = [...new Set(Object.keys(component.getManifestEntry("/sap.ui5/models") ?? {})
				.map((name) => component.getModel(name || undefined)))];
			for (const odata of models) {
				if (odata?.isA(["sap.ui.model.odata.v2.ODataModel", "sap.ui.model.odata.v4.ODataModel"])
					&& !odata.hasPendingChanges()) {
					odata.refresh();
				}
			}
		}
	}

	function show(state) {
		const before = model.getData();
		model.setData(state);
		if (state.version !== before.version) {
			refresh();
		}
		if (state.conflicts > before.conflicts) {
			const bundle = Library.getResourceBundleFor("ui5.odata.vault");
			MessageToast.show(bundle.getText("decisionNeeded", [state.conflicts]));
		}
	}

	/** SQLite where the app has it, else IndexedDB */
	function defaultStore(name) {
		return core.sqlitePlugin() ? core.sqliteStore(name) : core.indexedDbStore(name);
	}

	async function start({ component, services, name = "ui5-odata-vault", store, ...options }) {
		const vault = await core.Vault.start({
			...services ? { services } : await fromManifest(component), ...options, store: store ?? defaultStore(name)
		});
		vault.subscribe(show);
		model.setData(vault.state);
		return vault;
	}

	return {
		/**
		 * Start the component when this is done: its requests must find the vault.
		 * @param {object} options  as of the core's Vault.start
		 * @param {string} [options.component]  the app's component: its manifest names the services and what to keep
		 * @param {string[]} [options.services]  or their addresses
		 * @param {string} [options.name]  the database's name, if several apps share an origin
		 * @param {object} [options.store]  default: SQLite if the app has the plugin, else IndexedDB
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

		/**
		 * Gives a component the model "vault", and refreshes its OData models when the offline data has changed.
		 * @param {sap.ui.core.UIComponent} component
		 */
		connect(component) {
			component.setModel(model, "vault");
			connected.add(component);
		},

		/** Its state, read-only. */
		getModel() {
			return model;
		}
	};
});
