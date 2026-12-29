// What is on the device and how old it is, and the changes that are not sent yet: a view to put into a page of the app.
//   <mvc:XMLView viewName="ui5.odata.vault.OfflineData"/>
sap.ui.define([
	"sap/m/MessageBox", "sap/ui/Device", "sap/ui/core/Lib", "sap/ui/core/format/DateFormat", "sap/ui/core/library",
	"sap/ui/core/mvc/Controller", "sap/ui/model/json/JSONModel", "sap/ui/model/resource/ResourceModel", "./Vault", "./core"
], (MessageBox, Device, Library, DateFormat, coreLibrary, Controller, JSONModel, ResourceModel, Vault, core) => {
	"use strict";

	const { ValueState } = coreLibrary;
	const VALUE_STATES = {
		pending: ValueState.Information,
		conflict: ValueState.Error,
		rejected: ValueState.Error,
		unclear: ValueState.Warning
	};

	/** Edm type → the field of the filter dialog; other types cannot be filtered by */
	const KINDS = {
		"Edm.String": "text", "Edm.Boolean": "flag", "Edm.Date": "date", "Edm.DateTime": "date",
		"Edm.DateTimeOffset": "date",
		"Edm.Decimal": "number", "Edm.Double": "number", "Edm.Single": "number", "Edm.Int16": "number",
		"Edm.Int32": "number", "Edm.Int64": "number", "Edm.Byte": "number", "Edm.SByte": "number"
	};

	return Controller.extend("ui5.odata.vault.OfflineData", {
		onInit() {
			this.bundle = Library.getResourceBundleFor("ui5.odata.vault");
			const models = {
				i18n: new ResourceModel({ bundle: this.bundle }), device: new JSONModel(Device),
				vault: Vault.getModel(), filter: new JSONModel()
			};
			for (const [name, model] of Object.entries(models)) {
				this.getView().setModel(model, name);
			}
		},

		onSync() {
			return this._run((vault) => vault.sync());
		},

		onReset() {
			const remove = this.bundle.getText("resetAction"), pending = Vault.getModel().getProperty("/pending");
			const question = pending ? this.bundle.getText("resetUnsent", [pending]) : this.bundle.getText("resetQuestion");
			MessageBox[pending ? "warning" : "confirm"](question, {
				actions: [remove, MessageBox.Action.CANCEL],
				emphasizedAction: remove,
				onClose: (action) => {
					if (action === remove) { // changes that came after the question are not lost: then it fails
						this._run((vault) => vault.reset({ force: pending > 0 }));
					}
				}
			});
		},

		/** Asks which records of an entity set to keep */
		onChoose(event) {
			const { set, service, name, expand } = event.getSource().getBindingContext("vault").getObject();
			return this._run(async (vault) => {
				const fields = (await vault.fields(set, service)).filter(({ type }) => KINDS[type])
					.map((field) => ({ ...field, kind: KINDS[field.type], value: "", from: null, to: null }));
				this.getView().getModel("filter").setData({ set, service, name, expand, fields });
				this._dialog ??= this.loadFragment({ name: "ui5.odata.vault.Filter" });
				(await this._dialog).open();
			});
		},

		/** The filter dialog's field for a kind */
		createField(id, context) {
			return this.byId(context.getProperty("kind")).clone(id);
		},

		onFetch() {
			const { set, fields, ...options } = this.getView().getModel("filter").getData();
			const filled = fields.filter((f) => core.conditionFor(f, f));
			this.onCancel();
			return this._run((vault) => vault.fetch(set, {
				...options, filter: filled.map((f) => core.conditionFor(f, f)).join(" and "),
				selection: filled.map((f) => this._inWords(f)).join(", ")
			}));
		},

		onCancel() {
			this.byId("filter").close();
		},

		onMine(event) {
			this._decide(event, "mine");
		},

		onServer(event) {
			this._decide(event, "server");
		},

		_decide(event, choice) {
			const id = event.getSource().getBindingContext("vault").getProperty("id");
			return this._run((vault) => vault.resolve(id, choice));
		},

		async _run(work) {
			try {
				await work(await Vault.ready());
			} catch (error) {
				MessageBox.error(error.message);
			}
		},

		/** What is filled in for a field, to be shown with the data */
		_inWords({ kind, label, value, from, to }) {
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
		},

		/** The services' paths as headings: two of them can have sets of the same name */
		groupByService(context) {
			const service = context.getProperty("service");
			return { key: service, text: new URL(service).pathname };
		},

		formatSelection(origin, selection, filter) {
			if (origin) {
				return this.bundle.getText("loadedWith", [origin]);
			}
			return selection || filter || this.bundle.getText("allRecords");
		},

		formatSetStatus(fetchedAt, pending, conflicts) {
			if (conflicts) {
				return this.bundle.getText("toDecide", [conflicts]);
			}
			if (pending) {
				return this.bundle.getText("unsent", [pending]);
			}
			return this.bundle.getText(fetchedAt ? "synced" : "notLoaded");
		},

		formatSetState(fetchedAt, pending, conflicts) {
			if (conflicts) {
				return ValueState.Error;
			}
			if (pending) {
				return ValueState.Information;
			}
			return fetchedAt ? ValueState.Success : ValueState.Warning;
		},

		formatTitle(kind, set, title) {
			return kind ? this.bundle.getText(`kind_${kind}`, [set, title]) : "";
		},

		formatState(state) {
			return state ? this.bundle.getText(state) : "";
		},

		formatValueState(state) {
			return VALUE_STATES[state] ?? ValueState.None;
		},

		formatReason(state, deleted, message) {
			if (state === "conflict") {
				return this.bundle.getText(deleted ? "conflictDeleted" : "conflictChanged");
			}
			return state === "unclear" ? this.bundle.getText("unclearReason") : message;
		},

		formatValue(value) {
			return value === null || value === undefined || value === "" ? "–" : String(value);
		}
	});
});
