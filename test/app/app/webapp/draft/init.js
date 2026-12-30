// Starts the vault, then the app as before.
sap.ui.define(["ui5/odata/vault/Vault"], (Vault) => {
	"use strict";

	Vault.start({ component: "shop.orders.draft", name: "orders-draft" }).finally(() => {
		sap.ui.require(["sap/ui/core/ComponentSupport"]);
	});
});
