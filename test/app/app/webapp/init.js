// All the app needs for offline data: start the vault, then the app as before. The bar above the app is optional.
sap.ui.define([
	"sap/ui/core/Component", "sap/ui/core/mvc/XMLView", "ui5/odata/vault/Vault"
], (Component, XMLView, Vault) => {
	"use strict";

	const mode = new URLSearchParams(window.location.search).get("vault") ?? "auto";
	Vault.start({ component: "shop.orders", mode }).finally(() => {
		sap.ui.require(["sap/ui/core/ComponentSupport"]);
	});

	/** The data has changed: every model of the app reads it again */
	const refresh = () => {
		const app = Component.registry.filter((c) => c.isA("shop.orders.Component"))[0];
		for (const name of [undefined, "stock"]) {
			app.getModel(name).refresh();
		}
	};
	XMLView.create({ viewName: "shop.orders.view.VaultBar", id: "vaultBar" }).then((view) => {
		view.setModel(Vault.getModel(), "vault");
		for (const id of ["fetch", "fetchSome", "fetchStock", "update", "sync", "changes"]) {
			view.byId(id).attachDone(refresh);
		}
		view.placeAt("vault");
	});
});
