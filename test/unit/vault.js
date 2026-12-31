// A vault in a page without an app, against the test app's services: the tests are the app.
import { goOffline, goOnline, intercept } from "./network.js";

export const ORDERS = "/odata/v4/orders/";
export const ORDERS_V2 = "/odata/v2/orders/";
export const STOCK = "/odata/v4/stock/";
export const PICTURES = "/odata/v4/pictures/";
export const DRAFTS = "/odata/v4/drafts/";

const ACCEPT = { Accept: "application/json;odata.metadata=minimal;IEEE754Compatible=true" };
const JSON_BODY = { "Content-Type": "application/json" };
const ANY = { "If-Match": "*" };

/** The keys of the test data */
export const guid = (kind, n) => `${String(kind).padStart(8, "0")}-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** An empty page with UI5 and the library: need(module, ...) loads UI5 modules there */
export async function openPage(page) {
	await page.goto("/app/empty.html");
	await page.evaluate(async () => {
		globalThis.need = (...names) => new Promise((resolve, reject) => {
			globalThis.sap.ui.require(names, (...modules) => resolve(modules), reject);
		});
		const [Core] = await globalThis.need("sap/ui/core/Core");
		await Core.ready();
	});
}

/** The vault's API from outside of the page; its state has to be asked for */
function remote(page) {
	const call = (method) => (...args) => page.evaluate(([name, given]) => globalThis.vault[name](...given),
		[method, args]);
	const methods = ["fetch", "update", "sync", "reset", "resolve", "stop"].map((name) => [name, call(name)]);
	return { ...Object.fromEntries(methods), state: () => page.evaluate(() => globalThis.vault.state) };
}

/** Requests of the app in the page. Files go in and out as hex. */
const inPage = (page) => (url, init) => page.evaluate(async ([address, { file, ...options }]) => {
	const body = file === undefined ? options.body : Uint8Array.fromHex(file);
	const response = await fetch(address, { ...options, body });
	const bytes = new Uint8Array(await response.arrayBuffer());
	return { status: response.status, type: response.headers.get("content-type"), bytes: bytes.toHex() };
}, [url, init]);

/** Requests of someone else, who works on the server directly */
async function directly(url, { file, ...options }) {
	const response = await fetch(url, { ...options, ...file !== undefined && { body: Buffer.from(file, "hex") } });
	const bytes = Buffer.from(await response.arrayBuffer());
	return { status: response.status, type: response.headers.get("content-type"), bytes: bytes.toString("hex") };
}

/** One who sends requests: rows as JSON, files as hex */
function client(request, addressOf) {
	const exchange = async (path, options) => {
		const { status, type, bytes } = await request(addressOf(path), options), text = Buffer.from(bytes, "hex").toString();
		return { status, body: /json/.test(type ?? "") && text ? JSON.parse(text) : text };
	};
	const send = (method, path, body, headers) => exchange(path, { method, body: body && JSON.stringify(body),
		headers: { ...ACCEPT, ...body && JSON_BODY, ...headers } });
	return {
		send, get: (path) => send("GET", path),
		/** A body that is no JSON: a  */
		sendText: (path, body, type) => exchange(path, { method: "POST", body, headers: { "Content-Type": type } }),
		file: (path) => request(addressOf(path), { method: "GET" }),
		upload: async (path, bytes, type = "image/webp") => (await request(addressOf(path), { method: "PUT",
			file: Buffer.from(bytes).toString("hex"), headers: { "Content-Type": type, ...ANY } })).status,
		remove: async (path) => (await send("DELETE", path, undefined, ANY)).status
	};
}

/**
 * Opens the page, again if it is open, and starts a vault there.
 * @param {import("@playwright/test").Page} page
 * @param {object} [options]  as of Vault.start, and:
 * @param {string} [options.service]  where paths without "/" lead
 * @param {string} [options.name]  the database: the same one again is a restart of the app
 * @param {boolean} [options.isOnline]
 */
export async function openVault(page, { service = ORDERS, name = "vault", isOnline = true, ...options } = {}) {
	await openPage(page);
	const { origin } = new URL(page.url()), sent = [];
	const online = (there) => (there ? goOnline(page) : goOffline(page));
	const addressOf = (path) => new URL(path, `${origin}${service}`).href;
	await online(isOnline);
	page.on("request", (request) => { if (request.url().startsWith(`${origin}/odata/`)) sent.push(request.url()); });
	await page.evaluate(async ([database, given]) => {
		const [{ Vault, indexedDbStore }, models] = await globalThis.need("ui5/odata/vault/core", "ui5/odata/vault/models");
		globalThis.vault = await Vault.start({ ...given, models, store: indexedDbStore(database) });
	}, [name, { services: [service], automatic: false, ...options }]);
	const other = client(directly, addressOf);
	return {
		...client(inPage(page), addressOf), vault: remote(page), online, sent, origin,
		network: (answer) => intercept(page, answer),
		/** Someone else, always with the server and whatever is there */
		other: { ...other, send: (method, path, body) => other.send(method, path, body, method === "GET" ? {} : ANY) }
	};
}

/** What the store has: the entries' keys */
export const stored = (page, name = "vault") => page.evaluate(async (database) => {
	const [{ indexedDbStore }] = await globalThis.need("ui5/odata/vault/core");
	const store = await indexedDbStore(database), entries = await store.all();
	store.close();
	return entries.map(([key]) => key);
}, name);

/**
 * Counts what is written to the store.
 * @param {import("@playwright/test").Page} page
 * @param {string} prefix  of the entries' keys
 * @param {string} [kind]  of the changes
 * @returns {Promise<() => Promise<number>>}  how many since the last time
 */
export async function watchStore(page, prefix, kind) {
	await page.evaluate(() => {
		const { put } = globalThis.IDBObjectStore.prototype;
		globalThis.written = [];
		globalThis.IDBObjectStore.prototype.put = function (value, key) {
			globalThis.written.push([String(key), value.kind]);
			return put.call(this, value, key);
		};
	});
	return async () => {
		const written = await page.evaluate(() => globalThis.written.splice(0));
		return written.filter(([key, ofKind]) => key.startsWith(prefix) && (!kind || kind === ofKind)).length;
	};
}

/** The parts of a multipart body @param {string} boundary @param {string[]} parts */
export const multipart = (boundary, parts) => [...parts.map((part) => `--${boundary}\r\n${part}`), `--${boundary}--`, ""].join("\r\n");
