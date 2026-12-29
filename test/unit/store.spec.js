// The stores a packaged app can use, SQLite through the shape of Capacitor's plugin.
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "@playwright/test";
import { sqlitePlugin, sqliteStore } from "../../src/vault/index.js";

/** @capacitor-community/sqlite as a page sees it on iOS, on Node's SQLite */
function plugin(files = new Map()) {
	const open = new Map();
	const db = ({ database }) => {
		if (!open.has(database)) throw new Error(`No available connection for ${database}`);
		return open.get(database);
	};
	return {
		async createConnection({ database, encrypted, mode }) {
			if (open.has(database)) throw new Error("Connection already exists");
			if (encrypted !== (mode === "secret")) throw new Error("mode");
			if (!files.has(database)) files.set(database, new DatabaseSync(":memory:"));
			open.set(database, files.get(database));
		},
		async closeConnection(options) { db(options); open.delete(options.database); },
		async open(options) { db(options); },
		async execute(options) { db(options).exec(options.statements); },
		async query(options) {
			const values = db(options).prepare(options.statement).all(...options.values);
			return { values: values.length ? [{ ios_columns: ["key", "value"] }, ...values] : [] };
		},
		async executeSet(options) {
			const target = db(options);
			target.exec("BEGIN");
			try {
				for (const { statement, values } of options.set) target.prepare(statement).run(...values);
				target.exec("COMMIT");
			} catch (error) {
				target.exec("ROLLBACK");
				throw error;
			}
		}
	};
}

test("SQLite keeps, replaces and removes, and is there after a reload of the page", async () => {
	const sqlite = plugin(), store = await sqliteStore("app", { plugin: sqlite });
	expect(await store.all()).toEqual([]);
	await store.write([["a", { text: "Übergröße 'x'" }], ["b", 1]], []);
	await store.write([["a", { text: "new" }]], ["b"]);
	await store.write([], []);
	const again = await sqliteStore("app", { plugin: sqlite }); // the plugin still has the old connection
	expect(await again.all()).toEqual([["a", { text: "new" }]]);
	await again.close();
});

test("SQLite writes all or nothing", async () => {
	const store = await sqliteStore("app", { plugin: plugin() });
	await store.write([["a", 1]], []);
	await expect(store.write([["b", 2], [null, 3]], ["a"])).rejects.toThrow();
	expect(await store.all()).toEqual([["a", 1]]);
});

test("the plugin is used only in a packaged app that has it", async () => {
	const CapacitorSQLite = {}, app = (native) => ({ isNativePlatform: () => native, Plugins: { CapacitorSQLite } });
	expect(sqlitePlugin({ Capacitor: app(true) })).toBe(CapacitorSQLite);
	expect(sqlitePlugin({ Capacitor: app(false) })).toBe(null);
	expect(sqlitePlugin({})).toBe(null);
	await expect(sqliteStore("app")).rejects.toThrow("@capacitor-community/sqlite");
});
