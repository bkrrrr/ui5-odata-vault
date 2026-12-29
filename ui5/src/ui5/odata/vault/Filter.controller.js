// "Fetch with filter": one input per field, by its type; what is filled in becomes an OData $filter.
sap.ui.define([
	"sap/ui/core/Lib", "sap/ui/model/json/JSONModel", "./DialogController", "./core"
], (Library, JSONModel, DialogController, core) => {
	"use strict";

	/** Edm type → the fragment's input for it; other types cannot be filtered by */
	const KINDS = {
		"Edm.String": "text", "Edm.Boolean": "flag", "Edm.Date": "date", "Edm.DateTime": "date",
		"Edm.DateTimeOffset": "date",
		"Edm.Decimal": "number", "Edm.Double": "number", "Edm.Single": "number", "Edm.Int16": "number",
		"Edm.Int32": "number", "Edm.Int64": "number", "Edm.Byte": "number", "Edm.SByte": "number"
	};

	return DialogController.extend("ui5.odata.vault.Filter", {
		/**
		 * @param {ui5.odata.vault.FetchButton} opener
		 * @param {{ name: string, type: string, label: string }[]} fields
		 */
		async open(opener, fields) {
			await Library.load({ name: "sap.ui.layout" });
			this.model = new JSONModel({
				fields: fields.filter(({ type }) => KINDS[type]).map((field) => ({ ...field, value: "", from: null, to: null }))
			});
			return this.openFragment("ui5.odata.vault.Filter", opener, { filter: this.model });
		},

		createField(id, context) {
			const element = this.inFragment(KINDS[context.getProperty("type")]).clone(id);
			const [, second] = element.getFields();
			second?.addAriaLabelledBy(element.getLabelControl());
			return element;
		},

		onFetch() {
			const filter = this.model.getProperty("/fields").map((f) => core.conditionFor(f, f))
				.filter(Boolean).join(" and ");
			this.onClose();
			this.opener.run(filter);
		}
	});
});
