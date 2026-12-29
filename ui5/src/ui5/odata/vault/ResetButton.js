// Removes all offline data, after asking.
sap.ui.define(["sap/m/ButtonRenderer", "sap/m/MessageBox", "./VaultButton"], (ButtonRenderer, MessageBox, VaultButton) => {
	"use strict";

	/**
	 * @class ui5.odata.vault.ResetButton
	 * @extends ui5.odata.vault.VaultButton
	 */
	return VaultButton.extend("ui5.odata.vault.ResetButton", {
		metadata: { library: "ui5.odata.vault" },
		renderer: ButtonRenderer,

		init() {
			VaultButton.prototype.init.call(this);
			this.setText(this.getBundleText("reset"));
			this.setIcon("sap-icon://delete");
		},

		start() {
			const remove = this.getBundleText("resetAction");
			MessageBox.confirm(this.getBundleText("resetQuestion"), {
				actions: [remove, MessageBox.Action.CANCEL],
				emphasizedAction: remove,
				onClose: (action) => {
					if (action === remove) {
						this.run();
					}
				}
			});
		},

		work(vault) {
			return vault.reset();
		}
	});
});
