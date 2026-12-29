sap.ui.define([
	"sap/m/MessageBox", "sap/ui/core/mvc/Controller", "sap/ui/core/routing/History"
], (MessageBox, Controller, History) => {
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
				this.getOwnerComponent().getRouter().navTo("orders", {}, true);
			} catch (error) {
				MessageBox.error(error.message);
			}
		},

		onBack() {
			if (History.getInstance().getPreviousHash() === undefined) {
				this.getOwnerComponent().getRouter().navTo("orders", {}, true);
			} else {
				window.history.go(-1);
			}
		}
	});
});
