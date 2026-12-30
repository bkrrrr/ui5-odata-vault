sap.ui.define(["sap/ui/core/UIComponent", "ui5/odata/vault/Vault"], (UIComponent, Vault) => {
	"use strict";

	return UIComponent.extend("shop.orders.draft.Component", {
		metadata: { manifest: "json", interfaces: ["sap.ui.core.IAsyncContentCreation"] },

		init() {
			UIComponent.prototype.init.call(this);
			Vault.connect(this);
			this.getRouter().initialize();
		}
	});
});
