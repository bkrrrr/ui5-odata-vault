// Sends the changes of all services, then loads everything again. What needs a decision is shown.
sap.ui.define(["sap/m/ButtonRenderer", "./VaultButton"], (ButtonRenderer, VaultButton) => {
	"use strict";

	/**
	 * @class ui5.odata.vault.SyncButton
	 * @extends ui5.odata.vault.VaultButton
	 */
	return VaultButton.extend("ui5.odata.vault.SyncButton", {
		metadata: {
			library: "ui5.odata.vault",
			properties: {
				/** Whether to open the list of changes when some need a decision */
				showConflicts: { type: "boolean", defaultValue: true }
			}
		},
		renderer: ButtonRenderer,

		init() {
			VaultButton.prototype.init.call(this);
			this.setText(this.getBundleText("sync"));
			this.setIcon("sap-icon://synchronize");
		},

		async work(vault) {
			await vault.sync();
			if (vault.state.conflicts && this.getShowConflicts()) {
				await this.openDialog("Changes");
			}
		}
	});
});
