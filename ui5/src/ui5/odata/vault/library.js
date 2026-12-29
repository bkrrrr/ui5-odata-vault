// Optional for offline data: the view OfflineData, and single controls.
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
			"ui5.odata.vault.FetchButton", "ui5.odata.vault.ResetButton", "ui5.odata.vault.Status", "ui5.odata.vault.SyncButton"
		],
		elements: [],
		noLibraryCSS: true
	});
});
