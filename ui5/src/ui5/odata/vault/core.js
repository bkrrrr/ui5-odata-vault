// The vault without its UI5 model: for stores of an app's own choice, and for tests.
sap.ui.define([
	"./core/Vault", "./core/errors", "./core/store/indexeddb", "./core/store/memory", "./core/store/sqlite"
], (Vault, Errors, indexedDbStore, memoryStore, Sqlite) => {
	"use strict";

	const { ODataError } = Errors;
	const { sqlitePlugin, sqliteStore } = Sqlite;

	return { Vault, ODataError, indexedDbStore, memoryStore, sqlitePlugin, sqliteStore };
});
