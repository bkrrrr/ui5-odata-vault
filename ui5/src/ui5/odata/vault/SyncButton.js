// Sends the changes of all services, then loads everything again. What needs a decision is shown.
sap.ui.define(["sap/m/ButtonRenderer", "./ChangesDialog", "./VaultButton"], (ButtonRenderer, ChangesDialog, VaultButton) => {
	"use strict";

	/**
	 * @class ui5.odata.vault.SyncButton
	 * @extends ui5.odata.vault.VaultButton
	 */
	const SyncButton = VaultButton.extend("ui5.odata.vault.SyncButton", {
		metadata: { library: "ui5.odata.vault" },
		renderer: ButtonRenderer,

		init() {
			VaultButton.prototype.init.call(this);
			this.setText(this.getBundleText("sync"));
			this.setIcon("sap-icon://synchronize");
		},

		async work(vault) {
			await vault.sync();
			if (vault.state.conflicts) {
				ChangesDialog.open(this);
			}
		}
	});
	return SyncButton;
});
