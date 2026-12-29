// Starts the vault, then the app as before.
sap.ui.define(["ui5/odata/vault/Vault"], (Vault) => {
	"use strict";

	const mode = new URLSearchParams(window.location.search).get("vault") ?? "auto";
	Vault.start({ component: "shop.orders", mode }).finally(() => {
		sap.ui.require(["sap/ui/core/ComponentSupport"]);
	});
});
