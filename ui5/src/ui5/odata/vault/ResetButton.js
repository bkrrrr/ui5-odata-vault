// Removes all offline data, after asking.
sap.ui.define([
	"sap/m/ButtonRenderer", "sap/m/MessageBox", "./Vault", "./VaultButton"
], (ButtonRenderer, MessageBox, Vault, VaultButton) => {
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
			const pending = Vault.getModel().getProperty("/pending");
			const question = pending ? this.getBundleText("resetUnsent", [pending]) : this.getBundleText("resetQuestion");
			MessageBox[pending ? "warning" : "confirm"](question, {
				actions: [remove, MessageBox.Action.CANCEL],
				emphasizedAction: remove,
				onClose: (action) => {
					if (action === remove) {
						this.run(pending > 0);
					}
				}
			});
		},

		/** Changes that came after the question are not lost: then it fails */
		work(vault, force) {
			return vault.reset({ force });
		}
	});
});
