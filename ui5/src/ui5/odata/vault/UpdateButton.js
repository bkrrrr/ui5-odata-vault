// Loads everything again that was fetched.
sap.ui.define(["sap/m/ButtonRenderer", "./VaultButton"], (ButtonRenderer, VaultButton) => {
	"use strict";

	/**
	 * @class ui5.odata.vault.UpdateButton
	 * @extends ui5.odata.vault.VaultButton
	 */
	return VaultButton.extend("ui5.odata.vault.UpdateButton", {
		metadata: { library: "ui5.odata.vault" },
		renderer: ButtonRenderer,

		init() {
			VaultButton.prototype.init.call(this);
			this.setText(this.getBundleText("update"));
			this.setIcon("sap-icon://refresh");
		},

		work(vault) {
			return vault.update();
		}
	});
});
