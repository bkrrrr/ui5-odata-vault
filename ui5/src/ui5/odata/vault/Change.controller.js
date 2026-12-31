// One change that is not sent yet, and the decision about it: the target of the app's route "offlineChange".
sap.ui.define([
	"sap/m/MessageBox", "sap/ui/core/Lib", "sap/ui/core/mvc/Controller", "sap/ui/model/json/JSONModel",
	"sap/ui/model/resource/ResourceModel", "./formatters", "./Vault"
], (MessageBox, Library, Controller, JSONModel, ResourceModel, formatters, Vault) => {
	"use strict";

	return Controller.extend("ui5.odata.vault.Change", {
		...formatters,
		onInit() {
			const bundle = Library.getResourceBundleFor("ui5.odata.vault");
			this.getView().setModel(new ResourceModel({ bundle }), "i18n");
			this.getView().setModel(new JSONModel(), "change");
			this.getOwnerComponent().getRouter().attachRouteMatched((event) => {
				const { name, arguments: { id } } = event.getParameters();
				this._id = name === "offlineChange" ? decodeURIComponent(id) : null;
				this._show();
			});
			this._changes = Vault.getModel().bindList("/changes");
			this._changes.attachChange(this._show, this);
		},

		onExit() {
			this._changes.destroy();
		},

		onBack() {
			this.getOwnerComponent().getRouter().navTo("offlineData");
		},

		onMine() {
			return this._decide("mine");
		},

		onServer() {
			return this._decide("server");
		},

		async _decide(choice) {
			try {
				await (await Vault.ready()).resolve(this._id, choice);
			} catch (error) {
				MessageBox.error(error.message);
			}
		},

		/** By its id, not its place in the list: that moves when others are sent. Sent or decided: back to the list */
		_show() {
			if (!this._id) {
				return;
			}
			const change = Vault.getModel().getProperty("/changes").find(({ id }) => id === this._id);
			if (change) {
				this.getView().getModel("change").setData(change);
			} else {
				this.getOwnerComponent().getRouter().navTo("offlineData", {}, true);
			}
		}
	});
});
