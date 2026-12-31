// The vault wraps XMLHttpRequest and fetch: the app must not notice, whoever answers.
import { expect, test } from "../counting/page.js";
import { ORDERS, PICTURES, guid, openPage, openVault } from "./vault.js";

/** Requests in the page by XMLHttpRequest, and what an app can see of each */
const xhr = (page, requests) => page.evaluate((all) => Promise.all(all.map(({ url, type = "", async = true, abort }) => (
	new Promise((resolve) => {
		const request = new XMLHttpRequest(), events = [];
		for (const name of ["load", "error", "abort", "loadend"]) request[`on${name}`] = () => events.push(name);
		request.addEventListener("loadend", () => {
			const { status, statusText, readyState, response, responseURL } = request;
			const [text, xml] = type ? [] : [request.responseText, request.responseXML?.documentElement.localName];
			resolve({ events: events.join(), status, statusText, readyState, response, text, xml,
				path: responseURL && new URL(responseURL).pathname,
				header: request.getResponseHeader("Content-Type"), headers: request.getAllResponseHeaders() });
		});
		request.open("GET", url, async);
		if (async) Object.assign(request, { responseType: type, timeout: 60_000, withCredentials: true });
		if (async) request.setRequestHeader("Accept", "*/*");
		if (request.response || request.status || request.getResponseHeader("Content-Type")) events.push("too early");
		request.send();
		if (abort) request.abort();
	})))), requests);
const OUR_HEADERS = expect.stringContaining("odata-version: 4.0\r\n");
const NOTES = `${ORDERS}Notes`, MANIFEST = "/app/manifest.json";

test("XMLHttpRequest: the same from the server, from the device and for other addresses", async ({ page }) => {
	const { vault, online } = await openVault(page);
	await vault.fetch("Notes");
	await vault.fetch("Customers");
	const [other, sync, missing, json, metadata] = await xhr(page, [
		{ url: MANIFEST, type: "json" }, { url: MANIFEST, async: false }, { url: "/app/nothing.json" }, { url: NOTES, type: "json" },
		{ url: `${ORDERS}$metadata` }
	]);
	expect(other).toMatchObject({ events: "load,loadend", status: 200, statusText: "OK", response: { "sap.app": {} }, path: MANIFEST });
	expect(sync).toMatchObject({ events: "load,loadend", status: 200, text: expect.stringContaining("sap.app") });
	expect(missing).toMatchObject({ events: "load,loadend", status: 404, header: expect.stringContaining("text/html") });
	expect(json).toMatchObject({ events: "load,loadend", status: 200, readyState: 4, path: NOTES, response: { value: [{ ID: 1 }] } });
	expect(metadata).toMatchObject({ status: 200, xml: "Edmx", header: expect.stringContaining("application/xml") });

	await online(false);
	const [here, text, document, noJson, failed, bytes, nothing] = await xhr(page, [
		{ url: NOTES, type: "json" }, { url: NOTES }, { url: `${ORDERS}$metadata` }, { url: `${ORDERS}$metadata`, type: "json" },
		{ url: `${ORDERS}Orders` }, { url: NOTES, type: "arraybuffer" }, { url: `${ORDERS}Customers(5)/city`, type: "json" }
	]);
	expect(here).toMatchObject({ events: "load,loadend", status: 200, readyState: 4, path: NOTES, response: { value: [{ ID: 1 }] } });
	expect(text).toMatchObject({ text: JSON.stringify(here.response), xml: undefined, headers: OUR_HEADERS });
	expect(document).toMatchObject({ text: metadata.text, xml: "Edmx" });
	expect(noJson.response).toBe(null); // no JSON
	expect(failed).toMatchObject({ events: "load,loadend", status: 504 });
	expect(bytes).toMatchObject({ status: 200, response: expect.anything() });
	expect(nothing).toMatchObject({ status: 204, response: null, header: null });
});

test("XMLHttpRequest: aborted, and without a server", async ({ page }) => {
	const { vault, network } = await openVault(page, { service: PICTURES });
	await vault.fetch("Products", { media: ["image"] });
	await network(() => null);
	const NOTHING = { status: 0, readyState: 4, path: "" };
	expect(await xhr(page, [{ url: `${PICTURES}Products`, abort: true }, { url: MANIFEST, abort: true }])).toMatchObject([
		{ events: "abort,loadend", ...NOTHING }, { events: "abort,loadend", status: 0 }]);
	const [text] = await xhr(page, [{ url: `${PICTURES}Products(${guid(3, 1)})/image` }]);
	expect(text).toMatchObject({ status: 200, header: expect.stringContaining("image/") });
	const seen = await page.evaluate(() => new Promise((resolve) => {
		const request = new XMLHttpRequest(), events = [];
		const count = () => events.push("replaced");
		request.onload = count;
		request.onload = () => events.push("load");
		request.onerror = count;
		request.onerror = null;
		request.overrideMimeType("text/plain");
		request.onloadend = () => {
			request.abort(); // it is over: nothing happens any more
			const { onerror, onload, timeout, withCredentials, upload, DONE } = request;
			resolve([events, onerror, typeof onload, timeout, withCredentials, upload === null, DONE,
				XMLHttpRequest.DONE, request instanceof XMLHttpRequest]);
		};
		request.open("GET", "/app/manifest.json");
		request.send();
	}));
	expect(seen).toEqual([["load"], null, "function", 0, false, false, 4, 4, true]);
});

test("an error in the store is a failed request, not an endless one", async ({ page }) => {
	const { vault, online } = await openVault(page);
	await vault.fetch("Notes");
	await online(false);
	const [xhrStatus, fetchError, before] = await page.evaluate(async (url) => {
		const { add, put } = globalThis.IDBObjectStore.prototype;
		globalThis.IDBObjectStore.prototype.put = function (...args) { // no space left, for example
			put.apply(this, args);
			return add.apply(this, args);
		};
		const change = { method: "POST", body: JSON.stringify({ ID: 5 }) };
		const status = await new Promise((resolve) => {
			const request = new XMLHttpRequest();
			request.open(change.method, url);
			request.onerror = () => resolve(request.status);
			request.send(change.body);
		});
		const failure = await fetch(url, change).then(() => null, (error) => error.name);
		return [status, failure, globalThis.vault.state.pending];
	}, NOTES);
	expect([xhrStatus, fetchError, before]).toEqual([0, "ConstraintError", 0]);
});

test("fetch: a Request, an abort, and no server", async ({ page }) => {
	const { vault, network } = await openVault(page);
	await vault.fetch("Notes");
	const seen = await page.evaluate(async ([notes, manifest]) => {
		const outcome = (promise) => promise.then(({ status }) => status, (error) => error.name);
		const signal = globalThis.AbortSignal.abort(), other = new URL(manifest, document.baseURI);
		return [await outcome(fetch(new Request(notes))), await outcome(fetch(other)),
			await outcome(fetch(notes, { signal })), (await fetch(notes)).url.endsWith(notes)];
	}, [NOTES, MANIFEST]);
	expect(seen).toEqual([200, 200, "AbortError", true]);
	await network(({ method }) => (method === "HEAD" ? { status: 200 } : null)); // gone after it was there
	const lost = await page.evaluate((url) => fetch(url, { method: "POST", body: "{}" })
		.then(() => null, (error) => error.message), NOTES);
	expect(lost).toBe("Failed to fetch");
	expect((await vault.state()).pending).toBe(0);
});

test("stop puts the page's own back, unless someone wrapped them again", async ({ page }) => {
	await openPage(page);
	const [same, kept] = await page.evaluate(async () => {
		const [{ Vault, indexedDbStore }, models] = await globalThis.need("ui5/odata/vault/core", "ui5/odata/vault/models");
		const start = () => Vault.start({
			services: ["/odata/v4/orders"], models, store: indexedDbStore("vault"), automatic: false
		});
		const own = [XMLHttpRequest, fetch];
		const first = await start();
		await first.stop();
		const isSame = window.XMLHttpRequest === own[0] && window.fetch === own[1];
		const second = await start(), Other = class extends XMLHttpRequest {}, other = (...args) => own[1](...args);
		Object.assign(window, { XMLHttpRequest: Other, fetch: other });
		await second.stop();
		return [isSame, window.XMLHttpRequest === Other && window.fetch === other];
	});
	expect([same, kept]).toEqual([true, true]);
});

test("a built app loads the library as one file", async ({ page }) => {
	test.skip(!!process.env.NODE_V8_COVERAGE, "coverage counts the files as they are written, one by one");
	const loaded = [];
	page.on("request", (request) => loaded.push(new URL(request.url()).pathname));
	await page.goto("/app/index.html");
	await page.waitForFunction(() => window.sap?.ui?.require?.("ui5/odata/vault/Vault"));
	expect(loaded.filter((path) => path.startsWith("/resources/ui5/odata/vault/") && path.endsWith(".js")))
		.toEqual(["/resources/ui5/odata/vault/library-preload.js"]);
});

test("HEAD without the server: the answer without its text", async ({ page }) => {
	const { vault, online, send } = await openVault(page);
	await vault.fetch("Orders");
	await online(false);
	expect(await send("HEAD", "")).toEqual({ status: 200, body: "" });
});
