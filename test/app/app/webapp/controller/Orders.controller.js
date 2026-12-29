// A normal V4 app: nothing here knows about offline data.
sap.ui.define([
	"sap/ui/core/mvc/Controller", "sap/ui/model/Filter", "sap/ui/model/FilterOperator", "sap/ui/model/Sorter"
], (Controller, Filter, FilterOperator, Sorter) => {
	"use strict";

	return Controller.extend("shop.orders.controller.Orders", {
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

		onFilter() {
			const search = this.byId("search").getValue(), status = this.byId("status").getSelectedKey();
			this._orders().filter([
				search && new Filter("title", FilterOperator.Contains, search),
				status && new Filter("status", FilterOperator.EQ, status)
			].filter(Boolean));
		},

		onSort() {
			this._orders().sort([new Sorter("total", true), new Sorter("number")]);
		},

		onCreate() {
			const title = this.getOwnerComponent().getModel("i18n").getResourceBundle().getText("newOrder");
			this._orders().create({ number: 2000, title, status: "O" });
		},

		onOpen(event) {
			const id = event.getSource().getBindingContext().getProperty("ID");
			this.getOwnerComponent().getRouter().navTo("order", { id });
		},

		_orders() {
			return this.byId("table").getBinding("items");
		}
	});
});
