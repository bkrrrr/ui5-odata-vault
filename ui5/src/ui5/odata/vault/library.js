// Optional controls for offline data: buttons to fetch, update, sync and reset it, its changes and its status.
sap.ui.define(["sap/ui/core/Lib", "sap/ui/core/library", "sap/m/library"], (Library) => {
	"use strict";

	return Library.init({
		name: "ui5.odata.vault",
		apiVersion: 2,
		version: "${version}",
		dependencies: ["sap.ui.core", "sap.m"],
		types: [],
		interfaces: [],
		controls: [
			"ui5.odata.vault.ChangesButton", "ui5.odata.vault.FetchButton", "ui5.odata.vault.ResetButton",
			"ui5.odata.vault.Status", "ui5.odata.vault.SyncButton", "ui5.odata.vault.UpdateButton"
		],
		elements: [],
		noLibraryCSS: true
	});
});
