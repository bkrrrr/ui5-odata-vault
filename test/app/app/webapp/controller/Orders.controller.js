// A normal V4 app: nothing here knows about offline data.
sap.ui.define([
	"sap/ui/core/mvc/Controller", "sap/ui/model/Filter", "sap/ui/model/FilterOperator", "sap/ui/model/Sorter"
], (Controller, Filter, FilterOperator, Sorter) => {
	"use strict";

	return Controller.extend("shop.orders.controller.Orders", {
		onInit() {
			const title = this.byId("count");
			this.getOwnerComponent().getModel().getMetaModel().requestObject("/").then(() => {
				const header = this.byId("orders").getBinding("items").getHeaderContext();
				title.setBindingContext(header, "headerContext");
				title.setModel(this.getOwnerComponent().getModel(), "headerContext");
			});
		},
		onFilter() {
			const search = this.byId("search").getValue(), status = this.byId("status").getSelectedKey();
			this.byId("orders").getBinding("items").filter([
				search && new Filter("title", FilterOperator.Contains, search),
				status && new Filter("status", FilterOperator.EQ, status)
			].filter(Boolean));
		},
		onSort() {
			this.byId("orders").getBinding("items").sort([new Sorter("total", true), new Sorter("number")]);
		},
		onOpen(event) {
			this.byId("detail").setBindingContext(event.getSource().getBindingContext());
			this.byId("app").to(this.byId("detail"));
		},
		onCreate() {
			this.byId("orders").getBinding("items").create({ number: 2000, title: "New order", status: "O" });
		},
		async onDelete() {
			const order = this.byId("detail").getBindingContext();
			this.byId("app").back();
			this.byId("detail").setBindingContext(null);
			await order.delete();
		},
		onBack() {
			this.byId("app").back();
		}
	});
});
