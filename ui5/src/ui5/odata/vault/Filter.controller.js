// "Fetch with filter": one input per field, by its type; what is filled in becomes an OData $filter.
sap.ui.define([
	"sap/ui/core/Lib", "sap/ui/core/date/UI5Date", "sap/ui/core/format/DateFormat", "sap/ui/model/json/JSONModel",
	"./DialogController"
], (Library, UI5Date, DateFormat, JSONModel, DialogController) => {
	"use strict";

	/** Edm type → the fragment's input for it; other types cannot be filtered by */
	const KINDS = {
		"Edm.String": "text", "Edm.Boolean": "flag", "Edm.Date": "date", "Edm.DateTimeOffset": "date",
		"Edm.Decimal": "number", "Edm.Double": "number", "Edm.Single": "number", "Edm.Int16": "number",
		"Edm.Int32": "number", "Edm.Int64": "number", "Edm.Byte": "number", "Edm.SByte": "number"
	};

	const FILTERS = {
		text: ({ name, value }) => (value ? `contains(${name},'${value.replace(/'/g, "''")}')` : ""),
		flag: ({ name, value }) => (value ? `${name} eq ${value}` : ""),
		number: ({ name, from, to }) => [from && `${name} ge ${from}`, to && `${name} le ${to}`].filter(Boolean).join(" and "),
		date: ({ name, type, from, to }) => {
			if (!from) {
				return "";
			}
			const last = to ?? from;
			if (type === "Edm.Date") {
				const day = DateFormat.getDateInstance({ pattern: "yyyy-MM-dd" });
				return `${name} ge ${day.format(from)} and ${name} le ${day.format(last)}`;
			}
			const after = UI5Date.getInstance(last.getFullYear(), last.getMonth(), last.getDate() + 1);
			return `${name} ge ${from.toISOString()} and ${name} lt ${after.toISOString()}`;
		}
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
			const filter = this.model.getProperty("/fields").map((f) => FILTERS[KINDS[f.type]](f)).filter(Boolean).join(" and ");
			this.onClose();
			this.opener.run(filter);
		}
	});
});
