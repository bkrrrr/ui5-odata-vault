// An app with an OData V2 model, and the vault's controls in its own view.
sap.ui.define(["sap/ui/core/UIComponent", "ui5/odata/vault/Vault"], (UIComponent, Vault) => {
	"use strict";

	return UIComponent.extend("shop.v2.Component", {
		metadata: { manifest: "json", interfaces: ["sap.ui.core.IAsyncContentCreation"] },

		init() {
			UIComponent.prototype.init.call(this);
			this.setModel(Vault.getModel(), "vault");
		}
	});
});
