// What the vault's buttons have in common: they run one thing, are busy meanwhile, and say when it failed.
sap.ui.define([
	"sap/m/Button", "sap/m/ButtonRenderer", "sap/m/MessageBox", "sap/ui/core/Lib",
	"sap/ui/core/mvc/Controller", "./Vault", "./library"
], (Button, ButtonRenderer, MessageBox, Library, Controller, Vault) => {
	"use strict";

	/**
	 * @abstract
	 * @class ui5.odata.vault.VaultButton
	 * @extends sap.m.Button
	 */
	return Button.extend("ui5.odata.vault.VaultButton", {
		metadata: {
			library: "ui5.odata.vault",
			abstract: true,
			events: {
				/** The data has changed: refresh what shows it */
				done: {},
				/** It failed. The message is shown, unless a handler calls preventDefault. */
				failed: { allowPreventDefault: true, parameters: { error: { type: "object" } } }
			}
		},
		renderer: ButtonRenderer,

		init() {
			Button.prototype.init?.call(this);
			this.setBusyIndicatorDelay(0);
			this.attachPress(this.start, this);
		},

		/** What a press does; FetchButton and ResetButton ask something first. */
		start() {
			return this.run();
		},

		/**
		 * To be implemented: what to do with the vault.
		 * @param {object} vault
		 * @returns {Promise<void>}
		 */
		work() {
			throw new Error("not implemented");
		},

		async run(...given) {
			this.setBusy(true);
			try {
				await this.work(await Vault.ready(), ...given);
				this.fireDone();
			} catch (error) {
				if (this.fireFailed({ error })) {
					MessageBox.error(error.message);
				}
			} finally {
				this.setBusy(false);
			}
		},

		/** Opens one of the library's dialogs: a fragment with its controller */
		async openDialog(name, ...given) {
			const controller = await Controller.create({ name: `ui5.odata.vault.${name}` });
			return controller.open(this, ...given);
		},

		getBundleText(key, values) {
			return Library.getResourceBundleFor("ui5.odata.vault").getText(key, values);
		}
	});
});
