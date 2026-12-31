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
		pending: 0, conflicts: 0, drafts: 0, changes: [], status: { kind: "", count: 0, state: "None" }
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
			const shown = [...new Set(Object.keys(component.getManifestEntry("/sap.ui5/models") ?? {})
				.map((name) => component.getModel(name || undefined)))];
			for (const odata of shown) {
				if (odata?.isA(["sap.ui.model.odata.v2.ODataModel", "sap.ui.model.odata.v4.ODataModel"])
					&& !odata.hasPendingChanges()) {
					odata.refresh();
				}
			}
		}
	}

	// What a status says is a kind and a count; the view turns them into words (formatters.js), in its own language.
	/** For a tag: a status only when offline data needs attention */
	function statusOf({ online, pending, conflicts }) {
		if (conflicts) {
			return { kind: "toDecide", count: conflicts, state: IndicationColor.Indication12 };
		}
		if (pending) {
			return { kind: "unsent", count: pending, state: online ? IndicationColor.Indication15 : IndicationColor.Indication13 };
		}
		return online ? { kind: "", count: 0, state: "None" } : { kind: "offline", count: 0, state: IndicationColor.Indication13 };
	}

	function statusOfSet({ fetchedAt, pending, conflicts }) {
		if (conflicts) {
			return { kind: "toDecide", count: conflicts, state: ValueState.Error };
		}
		if (pending) {
			return { kind: "unsent", count: pending, state: ValueState.Information };
		}
		return fetchedAt ? { kind: "synced", count: 0, state: ValueState.Success }
			: { kind: "notLoaded", count: 0, state: ValueState.Warning };
	}

	const CHANGE_STATES = {
		pending: ValueState.Information,
		conflict: ValueState.Error,
		rejected: ValueState.Error,
		unclear: ValueState.Warning
	};

	/** A change's reason: the library's text (reasonKey, translated by the view) or the server's own message */
	function textsOf({ state, deleted, message }) {
		const reasonKey = { conflict: deleted ? "conflictDeleted" : "conflictChanged", unclear: "unclearReason" }[state] ?? null;
		return { reasonKey, reason: reasonKey ? null : (message ?? null), status: { state: CHANGE_STATES[state] } };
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
