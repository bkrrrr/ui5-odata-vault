// The page's one vault, and its state as a JSON model.
//
//   Vault.start({ component: "my.app" })   in the init module, before the component exists
//   Vault.connect(component);              in its init: {vault>/online}, {vault>/pending}, {vault>/changes} ...
sap.ui.define([
	"./core", "./models", "sap/m/MessageToast", "sap/ui/core/Lib", "sap/ui/core/Manifest", "sap/ui/core/library",
	"sap/ui/model/BindingMode", "sap/ui/model/json/JSONModel"
], (core, models, MessageToast, Library, Manifest, coreLibrary, BindingMode, JSONModel) => {
	"use strict";

	const { IndicationColor, ValueState } = coreLibrary;
	const model = new JSONModel({
		online: true, busy: false, problem: null, version: 0, lastFetch: null, sets: [],
		pending: 0, conflicts: 0, drafts: 0, changes: [], status: { text: "", state: "None" }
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
			// its key is the entity set, or a name of its own next to "set"
			const service = addresses[name];
			return Object.entries(sets).map(([key, options]) => ({ set: key, ...options, name: key, service }));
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

	/** For a tag: a text only when offline data needs attention */
	function statusOf({ online, pending, conflicts }) {
		const bundle = Library.getResourceBundleFor("ui5.odata.vault");
		if (conflicts) {
			return { text: bundle.getText("toDecide", [conflicts]), state: IndicationColor.Indication12 };
		}
		if (pending) {
			return {
				text: bundle.getText("unsent", [pending]),
				state: online ? IndicationColor.Indication15 : IndicationColor.Indication13
			};
		}
		return online ? { text: "", state: "None" } : { text: bundle.getText("offline"), state: IndicationColor.Indication13 };
	}

	function statusOfSet({ fetchedAt, pending, conflicts }) {
		const bundle = Library.getResourceBundleFor("ui5.odata.vault");
		if (conflicts) {
			return { text: bundle.getText("toDecide", [conflicts]), state: ValueState.Error };
		}
		if (pending) {
			return { text: bundle.getText("unsent", [pending]), state: ValueState.Information };
		}
		return fetchedAt ? { text: bundle.getText("synced"), state: ValueState.Success }
			: { text: bundle.getText("notLoaded"), state: ValueState.Warning };
	}

	const CHANGE_STATES = {
		pending: ValueState.Information,
		conflict: ValueState.Error,
		rejected: ValueState.Error,
		unclear: ValueState.Warning
	};

	/** A change in words */
	function textsOf({ kind, state, deleted, message }) {
		const bundle = Library.getResourceBundleFor("ui5.odata.vault");
		const reasons = {
			conflict: bundle.getText(deleted ? "conflictDeleted" : "conflictChanged"), unclear: bundle.getText("unclearReason")
		};
		return {
			kindText: bundle.getText(`kind_${kind}`), reason: reasons[state] ?? message,
			status: { text: bundle.getText(state), state: CHANGE_STATES[state] }
		};
	}

	function show(state) {
		const before = model.getData();
		model.setData({
			...state, status: statusOf(state),
			sets: state.sets.map((set) => ({ ...set, status: statusOfSet(set) })),
			changes: state.changes.map((change) => ({ ...change, ...textsOf(change) }))
		});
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
			...services ? { services } : await fromManifest(component), models, ...options,
			store: store ?? defaultStore(name)
		});
		vault.subscribe(show);
		show(vault.state);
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
