// How an app starts the vault: what it takes from the manifest, and what it says when that does not fit.
import { expect, test } from "../counting/page.js";
import { ORDERS, openPage } from "./vault.js";

const orders = { "sap.app": { dataSources: { orders: { uri: ORDERS }, notes: { uri: "notes.xml", type: "ODataAnnotation" } } } };
const keeping = (keep) => ({ ...orders, "sap.ui5": { config: { "ui5.odata.vault": { keep } } } });

/** Starts the vault for a component with this manifest. @returns {Promise<object>} its state */
async function start(page, manifest, options = {}) {
	await openPage(page);
	await page.route("**/my/app/manifest.json*", (route) => route.fulfill({ json: manifest }));
	return page.evaluate(async (given) => {
		globalThis.sap.ui.loader.config({ paths: { "my/app": "/my/app" } });
		const [Vault] = await globalThis.need("ui5/odata/vault/Vault");
		globalThis.Vault = Vault;
		globalThis.vault = await Vault.start({ component: "my.app", automatic: false, ...given });
		return globalThis.vault.state;
	}, options);
}

test("the manifest names the services and what to keep; the vault starts once", async ({ page }) => {
	const state = await start(page, keeping({ orders: { Orders: { filter: "number lt 1005" }, Late: { set: "Orders" } } }));
	expect(state.sets.map((s) => [s.name, s.set])).toEqual([["Orders", "Orders"], ["Late", "Orders"]]);
	const again = await page.evaluate(async () => {
		const { Vault, vault } = globalThis;
		const isSame = await Vault.ready() === vault;
		await vault.stop();
		try { return Vault.start({ component: "my.app" }); } catch (error) { return [isSame, error.message]; }
	});
	expect(again).toEqual([true, "ui5-odata-vault: already started"]);
});

test("a manifest that does not fit", async ({ page }) => {
	await expect(start(page, { "sap.app": {} })).rejects.toThrow("the manifest of my.app has no OData data source");
	await expect(start(page, keeping({ stock: { Stock: {} } }))).rejects.toThrow("keeps data of \"stock\": no OData data source");
});

test("not started: asked for it, it says so", async ({ page }) => {
	await openPage(page);
	await expect(page.evaluate(async () => {
		const [Vault] = await globalThis.need("ui5/odata/vault/Vault");
		return Vault.ready();
	})).rejects.toThrow("not started, call Vault.start first");
});

test("a packaged app with the plugin keeps its data in SQLite", async ({ page }) => {
	await page.addInitScript(() => {
		const calls = globalThis.calls = [];
		const CapacitorSQLite = new Proxy({}, { get: (_, name) => async () => { calls.push(name); return {}; } });
		globalThis.Capacitor = { isNativePlatform: () => true, Plugins: { CapacitorSQLite } };
	});
	expect(await start(page, orders)).toMatchObject({ pending: 0, sets: [] });
	expect(await page.evaluate(() => globalThis.calls)).toEqual(
		["closeConnection", "createConnection", "open", "execute", "query"]);
});
