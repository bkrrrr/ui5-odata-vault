// Says when offline data needs attention: no connection, changes that wait, or a decision. Otherwise it is not there.
// As a tag of a side navigation's item, or anywhere else.
sap.ui.define([
	"sap/m/ObjectStatus", "sap/m/ObjectStatusRenderer", "sap/ui/core/Lib", "sap/ui/core/library", "./Vault", "./library"
], (ObjectStatus, ObjectStatusRenderer, Library, core, Vault) => {
	"use strict";

	const { IndicationColor } = core;

	/**
	 * @class ui5.odata.vault.Status
	 * @extends sap.m.ObjectStatus
	 */
	return ObjectStatus.extend("ui5.odata.vault.Status", {
		metadata: { library: "ui5.odata.vault" },
		renderer: ObjectStatusRenderer,

		init() {
			ObjectStatus.prototype.init?.call(this);
			this.setInverted(true);
			this._binding = Vault.getModel().bindProperty("/");
			this._binding.attachChange(this._show, this);
			this._show();
		},

		exit() {
			this._binding.detachChange(this._show, this);
			this._binding.destroy();
			ObjectStatus.prototype.exit?.call(this);
		},

		_show() {
			const { online, pending, conflicts } = Vault.getModel().getData();
			const bundle = Library.getResourceBundleFor("ui5.odata.vault");
			this.setVisible(!online || pending > 0);
			if (conflicts) {
				this.setText(bundle.getText("toDecide", [conflicts]));
				this.setState(IndicationColor.Indication12);
			} else {
				this.setText(pending ? bundle.getText("unsent", [pending]) : bundle.getText("offline"));
				this.setState(online ? IndicationColor.Indication15 : IndicationColor.Indication13);
			}
		}
	});
});
