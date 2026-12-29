// The changes that are not sent yet, and what to do about those the server did not take.
sap.ui.define([
	"sap/m/MessageBox", "sap/ui/core/library", "./DialogController", "./Vault"
], (MessageBox, core, DialogController, Vault) => {
	"use strict";

	const { ValueState } = core;
	const VALUE_STATES = {
		pending: ValueState.Information,
		conflict: ValueState.Error,
		rejected: ValueState.Error,
		unclear: ValueState.Warning
	};

	return DialogController.extend("ui5.odata.vault.Changes", {
		open(opener) {
			return this.openFragment("ui5.odata.vault.Changes", opener);
		},

		onMine(event) {
			return this._decide(event, "mine");
		},

		onServer(event) {
			return this._decide(event, "server");
		},

		/** The data has changed: the button that opened the dialog says so */
		onDone() {
			this.opener.fireDone();
		},

		async _decide(event, choice) {
			const id = event.getSource().getBindingContext("vault").getProperty("id");
			this.dialog.setBusy(true);
			try {
				const vault = await Vault.ready();
				await vault.resolve(id, choice);
				this.onDone();
			} catch (error) {
				MessageBox.error(error.message);
			} finally {
				this.dialog.setBusy(false);
			}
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
