// The page's one vault, and its state as a JSON model.
//
//   Vault.start({ services: ["/odata/v4/orders/"] })   in the init module, before the component exists
//   component.setModel(Vault.getModel(), "vault");      {vault>/online}, {vault>/lastFetch}, {vault>/sets} ...
sap.ui.define(["./core", "sap/ui/model/BindingMode", "sap/ui/model/json/JSONModel"], (core, BindingMode, JSONModel) => {
	"use strict";

	const model = new JSONModel({ online: true, busy: false, lastFetch: null, sets: [] });
	model.setDefaultBindingMode(BindingMode.OneWay);
	let starting = null;

	return {
		/**
		 * @param {object} options  as of the core's Vault.start; without a store, IndexedDB keeps the data
		 * @param {string} [options.name]  the database's name, if several apps share an origin
		 * @returns {Promise<object>} the vault: fetch, update, reset, state
		 */
		start({ name = "ui5-odata-vault", store = core.indexedDbStore(name), ...options }) {
			if (starting) {
				throw new Error("ui5-odata-vault: already started");
			}
			starting = core.Vault.start({ ...options, store }).then((vault) => {
				vault.subscribe((state) => model.setData(state));
				model.setData(vault.state);
				return vault;
			});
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
