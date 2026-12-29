sap.ui.define(["sap/ui/core/UIComponent"], (UIComponent) => {
	"use strict";

	return UIComponent.extend("shop.orders.Component", {
		metadata: { manifest: "json", interfaces: ["sap.ui.core.IAsyncContentCreation"] },

		init() {
			UIComponent.prototype.init.call(this);
			this.getRouter().initialize();
		}
	});
});
