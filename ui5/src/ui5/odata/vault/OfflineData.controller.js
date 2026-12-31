// What is on the device and how old it is, and the changes that are not sent yet: the target of the app's route
// "offlineData".
sap.ui.define([
	"sap/m/MessageBox", "sap/ui/core/Lib", "sap/ui/core/mvc/Controller", "sap/ui/model/resource/ResourceModel", "./formatters", "./Vault"
], (MessageBox, Library, Controller, ResourceModel, formatters, Vault) => {
	"use strict";

	return Controller.extend("ui5.odata.vault.OfflineData", {
		...formatters,
		onInit() {
			this.bundle = Library.getResourceBundleFor("ui5.odata.vault");
			this.getView().setModel(new ResourceModel({ bundle: this.bundle }), "i18n");
			this.getOwnerComponent().getRouter().getRoute("offlineData").attachPatternMatched(() => {
				if (Vault.getModel().getProperty("/conflicts")) {
					this.byId("tabs").setSelectedKey("changes");
				}
			});
		},

		onOpen(event) {
			const id = event.getSource().getBindingContext("vault").getProperty("id");
			this.getOwnerComponent().getRouter().navTo("offlineChange", { id: encodeURIComponent(id) });
		},

		onSync() {
			return this._run((vault) => vault.sync());
		},

		onReset() {
			const { pending: unsent, drafts } = Vault.getModel().getData();
			const remove = this.bundle.getText("resetAction"), pending = unsent + drafts;
			const question = pending ? this.bundle.getText("resetUnsent", [pending]) : this.bundle.getText("resetQuestion");
			MessageBox[pending ? "warning" : "confirm"](question, {
				actions: [remove, MessageBox.Action.CANCEL],
				emphasizedAction: remove,
				onClose: (action) => {
					if (action === remove) { // changes that came after the question are not lost: then it fails
						this._run((vault) => vault.reset({ force: pending > 0 }));
					}
				}
			});
		},

		async _run(work) {
			try {
				await work(await Vault.ready());
			} catch (error) {
				MessageBox.error(error.message);
			}
		}
	});
});
