// What the vault's dialogs have in common: a fragment that belongs to a button for as long as it is open.
sap.ui.define([
	"sap/ui/Device", "sap/ui/core/Fragment", "sap/ui/core/Lib", "sap/ui/core/mvc/Controller",
	"sap/ui/model/json/JSONModel", "sap/ui/model/resource/ResourceModel", "./Vault"
], (Device, Fragment, Library, Controller, JSONModel, ResourceModel, Vault) => {
	"use strict";

	return Controller.extend("ui5.odata.vault.DialogController", {
		/**
		 * @param {string} name  the fragment's
		 * @param {ui5.odata.vault.VaultButton} opener
		 * @param {Object<string, sap.ui.model.Model>} [models]  the dialog's own
		 */
		async openFragment(name, opener, models = {}) {
			this.opener = opener;
			this.bundle = Library.getResourceBundleFor("ui5.odata.vault");
			this.fragmentId = `${opener.getId()}-dialog`;
			this.dialog = await Fragment.load({ id: this.fragmentId, name, controller: this });
			const all = {
				i18n: new ResourceModel({ bundle: this.bundle }), device: new JSONModel(Device),
				vault: Vault.getModel(), ...models
			};
			for (const [key, model] of Object.entries(all)) {
				this.dialog.setModel(model, key);
			}
			opener.addDependent(this.dialog);
			this.dialog.open();
		},

		/** An element of the fragment (a controller's own byId looks in its view) */
		inFragment(id) {
			return Fragment.byId(this.fragmentId, id);
		},

		onClose() {
			this.dialog.close();
		},

		onAfterClose() {
			this.dialog.destroy();
			this.destroy();
		}
	});
});
