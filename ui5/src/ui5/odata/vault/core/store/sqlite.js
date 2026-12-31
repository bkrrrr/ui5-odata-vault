// SQLite as a store, for an app packaged with Capacitor that has the plugin @capacitor-community/sqlite. The plugin is
// used as Capacitor offers it to the page: no bundler needed.
sap.ui.define([], () => {
	"use strict";

	const CREATE = "CREATE TABLE IF NOT EXISTS entries (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);";
	const PUT = "INSERT OR REPLACE INTO entries (key, value) VALUES (?, ?);";
	const REMOVE = "DELETE FROM entries WHERE key = ?;";

	/** The plugin, if the app is a packaged one and has it */
	const sqlitePlugin = () => {
		const { Capacitor } = /** @type {any} */ (globalThis);
		return Capacitor?.isNativePlatform() ? Capacitor.Plugins.CapacitorSQLite : undefined;
	};

	/**
	 * @param {string} database  its name, one per app
	 * @param {object} [options]
	 * @param {any} [options.plugin]
	 * @param {boolean} [options.encrypted]  the app has to give the plugin a secret first (setEncryptionSecret)
	 * @returns {Promise<Store>}
	 */
	async function sqliteStore(database, { plugin = sqlitePlugin(), encrypted = false } = {}) {
		if (!plugin) throw new Error("ui5-odata-vault: the plugin @capacitor-community/sqlite is not there");
		// after a reload of the page the plugin still has the old connection
		await plugin.closeConnection({ database, readonly: false }).catch(() => {});
		const mode = encrypted ? "secret" : "no-encryption";
		await plugin.createConnection({ database, encrypted, mode, version: 1, readonly: false });
		await plugin.open({ database, readonly: false });
		await plugin.execute({ database, statements: CREATE, transaction: false, readonly: false });
		return {
			async all() {
				const { values = [] } = await plugin.query({
					database, statement: "SELECT key, value FROM entries;", values: [], readonly: false
				});
				// iOS puts the names of the columns first
				return values.filter((v) => !("ios_columns" in v)).map(({ key, value }) => [key, JSON.parse(value)]);
			},
			async write(puts, deletes) {
				const set = [
					...deletes.map((key) => ({ statement: REMOVE, values: [key] })),
					...puts.map(([key, value]) => ({ statement: PUT, values: [key, JSON.stringify(value)] }))
				];
				if (set.length) await plugin.executeSet({ database, set, transaction: true, readonly: false, returnMode: "no" });
			},
			close: () => plugin.closeConnection({ database, readonly: false })
		};
	}

	return { sqlitePlugin, sqliteStore };
});
