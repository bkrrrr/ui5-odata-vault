// "Fetch with filter": one row per field, by its type; what is filled in becomes an OData $filter.
sap.ui.define([
	"sap/m/Button", "sap/m/DateRangeSelection", "sap/m/Dialog", "sap/m/Input", "sap/m/Label", "sap/m/Select",
	"sap/m/library", "sap/ui/core/Item", "sap/ui/core/Lib", "sap/ui/core/date/UI5Date", "sap/ui/core/format/DateFormat",
	"sap/ui/layout/form/ColumnLayout", "sap/ui/layout/form/Form", "sap/ui/layout/form/FormContainer",
	"sap/ui/layout/form/FormElement"
], (Button, DateRangeSelection, Dialog, Input, Label, Select, mobile, Item, Library, UI5Date, DateFormat,
	ColumnLayout, Form, FormContainer, FormElement) => {
	"use strict";

	const { ButtonType, InputType } = mobile;
	const NUMBERS = /^Edm\.(?:Decimal|Double|Single|Int16|Int32|Int64|Byte|SByte)$/;
	const text = (key, values) => Library.getResourceBundleFor("ui5.odata.vault").getText(key, values);
	const quoted = (value) => `'${value.replace(/'/g, "''")}'`;

	/** The inputs for a field and what they say as a $filter; null for types nobody filters by */
	function inputsFor({ name, type, label }, ariaLabelledBy) {
		if (type === "Edm.String") {
			const input = new Input({ placeholder: text("contains") });
			return { controls: [input], filter: () => {
				const value = input.getValue();
				return value ? `contains(${name},${quoted(value)})` : "";
			} };
		}
		if (NUMBERS.test(type)) {
			const [from, to] = ["from", "to"].map((key) =>
				new Input({ type: InputType.Number, placeholder: text(key), ariaLabelledBy }));
			return { controls: [from, to], filter: () => [
				from.getValue() && `${name} ge ${from.getValue()}`, to.getValue() && `${name} le ${to.getValue()}`
			].filter(Boolean).join(" and ") };
		}
		if (type === "Edm.Boolean") {
			const select = new Select({ items: [
				new Item({ key: "", text: text("any") }), new Item({ key: "true", text: text("yes") }),
				new Item({ key: "false", text: text("no") })
			] });
			return { controls: [select], filter: () => {
				const key = select.getSelectedKey();
				return key ? `${name} eq ${key}` : "";
			} };
		}
		if (type === "Edm.Date" || type === "Edm.DateTimeOffset") {
			const range = new DateRangeSelection({ placeholder: label });
			const day = DateFormat.getDateInstance({ pattern: "yyyy-MM-dd" });
			return { controls: [range], filter: () => {
				const from = range.getDateValue(), to = range.getSecondDateValue() ?? from;
				if (!from) {
					return "";
				}
				if (type === "Edm.Date") {
					return `${name} ge ${day.format(from)} and ${name} le ${day.format(to)}`;
				}
				const after = UI5Date.getInstance(to.getFullYear(), to.getMonth(), to.getDate() + 1);
				return `${name} ge ${from.toISOString()} and ${name} lt ${after.toISOString()}`;
			} };
		}
		return null;
	}

	return {
		/**
		 * @param {sap.ui.core.Control} opener  the dialog belongs to it: its models, its lifetime
		 * @param {{ name: string, type: string, label: string }[]} fields
		 * @param {(filter: string) => void} onFetch
		 */
		open(opener, fields, onFetch) {
			const rows = fields.map((field) => {
				const label = new Label({ text: field.label });
				return { label, inputs: inputsFor(field, label) };
			}).filter(({ label, inputs }) => inputs || label.destroy());
			const dialog = new Dialog({
				title: text("fetchTitle"),
				contentWidth: "30rem",
				content: new Form({
					editable: true,
					layout: new ColumnLayout({ columnsM: 1, columnsL: 1, columnsXL: 1 }),
					formContainers: new FormContainer({
						formElements: rows.map(({ label, inputs }) =>
							new FormElement({ label, fields: inputs.controls }))
					})
				}),
				beginButton: new Button({
					text: text("fetchAction"),
					type: ButtonType.Emphasized,
					press: () => {
						const filter = rows.map((r) => r.inputs.filter()).filter(Boolean).join(" and ");
						dialog.close();
						onFetch(filter);
					}
				}),
				endButton: new Button({ text: text("cancel"), press: () => dialog.close() }),
				afterClose: () => dialog.destroy()
			});
			opener.addDependent(dialog);
			dialog.open();
		}
	};
});
