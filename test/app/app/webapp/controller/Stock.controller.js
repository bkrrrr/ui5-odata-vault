// The images in stock: each row changes its own.
sap.ui.define(["sap/m/MessageBox", "sap/ui/core/mvc/Controller"], (MessageBox, Controller) => {
	"use strict";

	return Controller.extend("shop.orders.controller.Stock", {
		onImageChosen(event) {
			const uploader = event.getSource(), row = uploader.getBindingContext("stock");
			if (event.getParameter("files")?.length) {
				uploader.setUploadUrl(`${row.getModel().getServiceUrl()}${row.getPath().slice(1)}/image`);
				uploader.upload();
			}
		},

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
