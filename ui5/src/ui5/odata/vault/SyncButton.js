// Sends the changes of all services, then loads everything again. What needs a decision is in the view OfflineData.
sap.ui.define(["sap/m/ButtonRenderer", "./VaultButton"], (ButtonRenderer, VaultButton) => {
	"use strict";

	/**
	 * @class ui5.odata.vault.SyncButton
	 * @extends ui5.odata.vault.VaultButton
	 */
	return VaultButton.extend("ui5.odata.vault.SyncButton", {
		metadata: { library: "ui5.odata.vault" },
		renderer: ButtonRenderer,

		init() {
			VaultButton.prototype.init.call(this);
			this.setText(this.getBundleText("sync"));
			this.setIcon("sap-icon://synchronize");
		},

		work(vault) {
			return vault.sync();
		}
	});
});
