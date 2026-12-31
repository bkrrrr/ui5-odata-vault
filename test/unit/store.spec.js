// The stores a packaged app can use, SQLite through the shape of Capacitor's plugin.
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "../counting/page.js";
import { openPage, openVault } from "./vault.js";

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

/** An app that has the plugin: its methods are in the app around the page, here in Node */
async function openApp(page) {
	const native = plugin(), methods = Object.keys(native);
	await page.exposeFunction("native", (method, options) => native[method](options));
	await page.addInitScript((names) => {
		const call = (name) => (options) => globalThis.native(name, options);
		const CapacitorSQLite = Object.fromEntries(names.map((name) => [name, call(name)]));
		globalThis.Capacitor = { isNativePlatform: () => true, Plugins: { CapacitorSQLite } };
	}, methods);
	await openStore(page);
}

async function openStore(page) {
	await openPage(page);
	await page.evaluate(async () => {
		const [{ sqliteStore }] = await globalThis.need("ui5/odata/vault/core");
		globalThis.store = await sqliteStore("app");
	});
}
const all = (page) => page.evaluate(() => globalThis.store.all());
const write = (page, ...entries) => page.evaluate((given) => globalThis.store.write(...given), entries);

test("SQLite keeps, replaces and removes, and is there after a reload of the page", async ({ page }) => {
	await openApp(page);
	expect(await all(page)).toEqual([]);
	await write(page, [["a", { text: "Übergröße 'x'" }], ["b", 1]], []);
	await write(page, [["a", { text: "new" }]], ["b"]);
	await write(page, [], []);
	await openStore(page); // the plugin still has the old connection
	expect(await all(page)).toEqual([["a", { text: "new" }]]);
	await page.evaluate(() => globalThis.store.close());
});

test("SQLite writes all or nothing", async ({ page }) => {
	await openApp(page);
	await write(page, [["a", 1]], []);
	await expect(write(page, [["b", 2], [null, 3]], ["a"])).rejects.toThrow("NOT NULL");
	expect(await all(page)).toEqual([["a", 1]]);
});

test("the plugin is used only in a packaged app that has it", async ({ page }) => {
	await openPage(page);
	const found = await page.evaluate(async () => {
		const [{ sqlitePlugin }] = await globalThis.need("ui5/odata/vault/core");
		const app = (native) => ({ isNativePlatform: () => native, Plugins: { CapacitorSQLite: "plugin" } });
		return [app(true), app(false), undefined].map((Capacitor) => {
			globalThis.Capacitor = Capacitor;
			return sqlitePlugin() ?? null;
		});
	});
	expect(found).toEqual(["plugin", null, null]);
	await expect(openStore(page)).rejects.toThrow("@capacitor-community/sqlite");
});

test("SQLite, encrypted by the plugin", async ({ page }) => {
	await openApp(page);
	const rows = await page.evaluate(async () => {
		const [{ sqliteStore }] = await globalThis.need("ui5/odata/vault/core");
		const store = await sqliteStore("secret", { encrypted: true });
		await store.write([["a", 1]], []);
		return store.all();
	});
	expect(rows).toEqual([["a", 1]]);
});

test("IndexedDB of a newer version of the app: the vault does not start, and the page works without it", async ({ page }) => {
	await openPage(page);
	await page.evaluate(() => new Promise((resolve) => {
		const opening = globalThis.indexedDB.open("vault", 9);
		opening.onsuccess = () => { opening.result.close(); resolve(null); };
	}));
	await expect(openVault(page)).rejects.toThrow("version");
	expect(await page.evaluate(async () => (await fetch("/odata/v4/orders/Orders/$count")).text())).toMatch(/^\d+$/);
});

test("IndexedDB: another page may delete it, and a page without locks can use it", async ({ page }) => {
	await openPage(page);
	const rows = await page.evaluate(async () => {
		Object.defineProperty(navigator, "locks", { value: undefined });
		const [{ indexedDbStore }] = await globalThis.need("ui5/odata/vault/core");
		const store = await indexedDbStore("shared");
		const kept = await store.exclusive(async () => {
			await store.write([["a", 1]], []);
			return store.all();
		});
		await new Promise((resolve, reject) => {
			const deleting = globalThis.indexedDB.deleteDatabase("shared");
			deleting.onsuccess = resolve;
			deleting.onblocked = reject;
		});
		return kept;
	});
	expect(rows).toEqual([["a", 1]]);
});
