sap.ui.define(["sap/m/MessageBox", "sap/ui/core/mvc/Controller"], (MessageBox, Controller) => {
	"use strict";

	return Controller.extend("shop.orders.controller.Order", {
		onInit() {
			this.getOwnerComponent().getRouter().getRoute("order").attachPatternMatched((event) => {
				this.getView().bindElement(`/Orders(${event.getParameter("arguments").id})`);
			});
		},

		async onDelete() {
			try {
				await this.getView().getBindingContext().delete();
				this.onBack();
			} catch (error) {
				MessageBox.error(error.message);
			}
		},

		onBack() {
			this.getOwnerComponent().getRouter().navTo("orders");
		}
	});
});
