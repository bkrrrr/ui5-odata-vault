// Optional for offline data: the views OfflineData and Change.
sap.ui.define(["sap/ui/core/Lib", "sap/ui/core/library", "sap/m/library", "sap/f/library"], (Library) => {
	"use strict";

	return Library.init({
		name: "ui5.odata.vault",
		apiVersion: 2,
		version: "${version}",
		dependencies: ["sap.ui.core", "sap.m", "sap.f"],
		types: [],
		interfaces: [],
		controls: [],
		elements: [],
		noLibraryCSS: true
	});
});
