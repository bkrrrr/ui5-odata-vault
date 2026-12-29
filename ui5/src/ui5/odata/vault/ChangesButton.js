// How many changes are not sent yet; a press lists them, and lets a person decide about conflicts.
sap.ui.define([
	"sap/m/ButtonRenderer", "./ChangesDialog", "./Vault", "./VaultButton"
], (ButtonRenderer, ChangesDialog, Vault, VaultButton) => {
	"use strict";

	/**
	 * @class ui5.odata.vault.ChangesButton
	 * @extends ui5.odata.vault.VaultButton
	 */
	return VaultButton.extend("ui5.odata.vault.ChangesButton", {
		metadata: { library: "ui5.odata.vault" },
		renderer: ButtonRenderer,

		init() {
			VaultButton.prototype.init.call(this);
			this.setIcon("sap-icon://pending");
			this._binding = Vault.getModel().bindProperty("/pending");
			this._binding.attachChange(this._show, this);
			this._show();
		},

		exit() {
			this._binding.detachChange(this._show, this);
			this._binding.destroy();
			VaultButton.prototype.exit?.call(this);
		},

		_show() {
			this.setText(this.getBundleText("changes", [Vault.getModel().getProperty("/pending")]));
		},

		start() {
			ChangesDialog.open(this);
		}
	});
});
