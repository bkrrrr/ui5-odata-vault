// What is on the device and how old it is, and the changes that are not sent yet: a view to put into a page of the app.
//   <mvc:XMLView viewName="ui5.odata.vault.OfflineData"/>
sap.ui.define([
	"sap/m/MessageBox", "sap/ui/core/Lib", "sap/ui/core/library", "sap/ui/core/mvc/Controller",
	"sap/ui/model/resource/ResourceModel", "./Vault"
], (MessageBox, Library, core, Controller, ResourceModel, Vault) => {
	"use strict";

	const { ValueState } = core;
	const VALUE_STATES = {
		pending: ValueState.Information,
		conflict: ValueState.Error,
		rejected: ValueState.Error,
		unclear: ValueState.Warning
	};

	return Controller.extend("ui5.odata.vault.OfflineData", {
		onInit() {
			this.bundle = Library.getResourceBundleFor("ui5.odata.vault");
			this.getView().setModel(new ResourceModel({ bundle: this.bundle }), "i18n");
			this.getView().setModel(Vault.getModel(), "vault");
		},

		onMine(event) {
			return this._decide(event, "mine");
		},

		onServer(event) {
			return this._decide(event, "server");
		},

		async _decide(event, choice) {
			const id = event.getSource().getBindingContext("vault").getProperty("id");
			const changes = this.byId("changes");
			changes.setBusy(true);
			try {
				await (await Vault.ready()).resolve(id, choice);
			} catch (error) {
				MessageBox.error(error.message);
			} finally {
				changes.setBusy(false);
			}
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
