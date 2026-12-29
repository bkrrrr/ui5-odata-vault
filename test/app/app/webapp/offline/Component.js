// The vault's controls around the app shop.orders, which stays as it is.
sap.ui.define(["sap/ui/core/UIComponent", "ui5/odata/vault/Vault"], (UIComponent, Vault) => {
	"use strict";

	return UIComponent.extend("shop.offline.Component", {
		metadata: { manifest: "json", interfaces: ["sap.ui.core.IAsyncContentCreation"] },

		init() {
			UIComponent.prototype.init.call(this);
			this.setModel(Vault.getModel(), "vault");
		}
	});
});
