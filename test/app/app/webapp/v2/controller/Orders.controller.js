sap.ui.define([
	"sap/m/MessageBox", "sap/ui/core/mvc/Controller", "sap/ui/model/Filter", "sap/ui/model/FilterOperator"
], (MessageBox, Controller, Filter, FilterOperator) => {
	"use strict";

	return Controller.extend("shop.v2.controller.Orders", {
		onUpdateFinished(event) {
			this.byId("count").setText(this._text("ordersCount", [event.getParameter("total")]));
		},

		onSearch(event) {
			const query = event.getParameter("query");
			this.byId("table").getBinding("items").filter(query ? new Filter("title", FilterOperator.Contains, query) : []);
		},

		onCreate() {
			this._model().create("/Orders", { number: 2000, title: this._text("newOrder"), status: "O" }, { error: this._failed });
		},

		onDelete() {
			const item = this.byId("table").getSelectedItem();
			if (item) {
				this._model().remove(item.getBindingContext().getPath(), { error: this._failed });
			}
		},

		onSave() {
			this._model().submitChanges({ error: this._failed });
		},

		/** The offline data has changed: read it again */
		onRefresh() {
			this._model().refresh(true);
		},

		_failed(error) {
			MessageBox.error(error.message);
		},

		_model() {
			return this.getOwnerComponent().getModel();
		},

		_text(key, values) {
			return this.getOwnerComponent().getModel("i18n").getResourceBundle().getText(key, values);
		}
	});
});
