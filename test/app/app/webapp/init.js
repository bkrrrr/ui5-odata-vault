// All the app needs for offline data: start the vault, then the app as before. The bar above the app is optional.
sap.ui.define(["sap/ui/core/mvc/XMLView", "ui5/odata/vault/Vault"], (XMLView, Vault) => {
	"use strict";

	const mode = new URLSearchParams(window.location.search).get("vault") ?? "auto";
	Vault.start({ services: ["/odata/v4/orders/"], mode });
	XMLView.create({ viewName: "shop.orders.view.VaultBar", id: "vaultBar" }).then((view) => {
		view.setModel(Vault.getModel(), "vault");
		view.placeAt("vault");
	});
	sap.ui.require(["sap/ui/core/ComponentSupport"]);
});
