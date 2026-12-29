// "Fetch with filter": one input per field, by its type; what is filled in becomes an OData $filter.
sap.ui.define([
	"sap/ui/core/Lib", "sap/ui/core/format/DateFormat", "sap/ui/model/json/JSONModel", "./DialogController", "./core"
], (Library, DateFormat, JSONModel, DialogController, core) => {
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
			const filled = this.model.getProperty("/fields").filter((f) => core.conditionFor(f, f));
			this.onClose();
			this.opener.run(filled.map((f) => core.conditionFor(f, f)).join(" and "), filled.map((f) => this._inWords(f)).join(", "));
		},

		/** What is filled in for a field, to be shown with the data */
		_inWords({ type, label, value, from, to }) {
			const kind = KINDS[type];
			if (kind === "text") {
				return this.bundle.getText("isLike", [label, value]);
			}
			if (kind === "flag") {
				return this.bundle.getText("is", [label, this.bundle.getText(value === "true" ? "yes" : "no")]);
			}
			const days = DateFormat.getDateInstance({ style: "medium" });
			const [first, last] = kind === "date" ? [days.format(from), days.format(to ?? from)] : [from, to];
			if (first && last) {
				return this.bundle.getText("isBetween", [label, first, last]);
			}
			return this.bundle.getText(first ? "isFrom" : "isUpTo", [label, first || last]);
		}
	});
});
