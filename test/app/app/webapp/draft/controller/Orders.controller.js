// A normal V4 app with drafts: nothing here knows about offline data.
sap.ui.define(["sap/m/MessageBox", "sap/ui/core/mvc/Controller"], (MessageBox, Controller) => {
	"use strict";

	return Controller.extend("shop.orders.draft.controller.Orders", {
		onInit() {
			const component = this.getOwnerComponent(), title = this.byId("count");
			title.setModel(component.getModel(), "header");
			component.getRouter().getRoute("orders").attachPatternMatched(() => {
				if (title.getBindingContext("header")) {
					this._orders().refresh(); // back from an order that may have changed
				} else {
					title.setBindingContext(this._orders().getHeaderContext(), "header");
				}
			});
		},

		async onCreate() {
			const title = this.getOwnerComponent().getModel("i18n").getResourceBundle().getText("newOrder");
			const context = this._orders().create({ number: 2000, title, status: "O" });
			try {
				await context.created();
				this._open(context);
			} catch (error) {
				if (!error.canceled) {
					MessageBox.error(error.message);
				}
			}
		},

		onOpen(event) {
			this._open(event.getSource().getBindingContext());
		},

		/** The key says whether it is the draft: "(ID=...,IsActiveEntity=false)" */
		_open(context) {
			this.getOwnerComponent().getRouter().navTo("order", { key: context.getPath().slice("/Orders".length) });
		},

		_orders() {
			return this.byId("table").getBinding("items");
		}
	});
});
