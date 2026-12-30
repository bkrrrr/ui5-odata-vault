// The images in stock: each row changes its own.
sap.ui.define(["sap/m/MessageBox", "sap/ui/core/mvc/Controller"], (MessageBox, Controller) => {
	"use strict";

	return Controller.extend("shop.orders.controller.Stock", {
		onUploaded(event) {
			const { status } = event.getParameters();
			if (status === 204) {
				this.byId("stock").getBinding("items").refresh();
			} else {
				MessageBox.error(this.getOwnerComponent().getModel("i18n").getResourceBundle().getText("uploadFailed", [status]));
			}
		}
	});
});
