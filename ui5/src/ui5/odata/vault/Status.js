// Whether the server can be reached, how old the offline data is, and how many changes are not sent.
sap.ui.define([
	"sap/m/ObjectStatus", "sap/m/ObjectStatusRenderer", "sap/ui/core/Lib", "sap/ui/core/date/UI5Date",
	"sap/ui/core/format/DateFormat", "sap/ui/core/library", "./Vault", "./library"
], (ObjectStatus, ObjectStatusRenderer, Library, UI5Date, DateFormat, core, Vault) => {
	"use strict";

	const { ValueState } = core;

	/**
	 * @class ui5.odata.vault.Status
	 * @extends sap.m.ObjectStatus
	 */
	return ObjectStatus.extend("ui5.odata.vault.Status", {
		metadata: { library: "ui5.odata.vault" },
		renderer: ObjectStatusRenderer,

		init() {
			ObjectStatus.prototype.init?.call(this);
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
			const { online, lastFetch, pending, conflicts } = Vault.getModel().getData();
			const bundle = Library.getResourceBundleFor("ui5.odata.vault");
			const age = lastFetch
				? bundle.getText("dataFrom", [DateFormat.getDateTimeInstance({ style: "short" }).format(UI5Date.getInstance(lastFetch))])
				: bundle.getText("noData");
			const parts = [bundle.getText(online ? "online" : "offline"), age];
			if (pending) {
				parts.push(bundle.getText("unsent", [pending]));
			}
			this.setText(parts.join(" · "));
			this.setIcon(online ? "sap-icon://connected" : "sap-icon://disconnected");
			if (conflicts) {
				this.setState(ValueState.Error);
			} else {
				this.setState(online ? ValueState.None : ValueState.Warning);
			}
		}
	});
});
