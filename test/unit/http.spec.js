// The vault wraps XMLHttpRequest: requests that are not its own must not notice.
import { expect, test } from "../counting/page.js";

test("other requests are left alone: abort, JSON, sync, errors", async ({ page }) => {
	await page.goto("/app/index.html");
	const seen = await page.evaluate(async () => {
		const send = (url, set = () => {}, async = true) => new Promise((resolve) => {
			const xhr = new XMLHttpRequest(), events = [];
			for (const type of ["load", "error", "abort", "loadend"]) xhr[`on${type}`] = () => events.push(type);
			xhr.addEventListener("loadend", () => resolve([events.join(), xhr.status, typeof xhr.response]));
			xhr.open("GET", url, async);
			set(xhr);
			xhr.send();
			if (set.abort) xhr.abort();
		});
		return {
			other: await send("/app/manifest.json", (x) => { x.responseType = "json"; }),
			sync: await send("/app/manifest.json", undefined, false),
			missing: await send("/app/nothing.json"),
			ours: await send("/odata/v4/orders/Notes", (x) => { x.responseType = "json"; }),
			aborted: await send("/odata/v4/orders/Notes", Object.assign(() => {}, { abort: true })),
			same: new XMLHttpRequest() instanceof XMLHttpRequest && XMLHttpRequest.DONE === 4
		};
	});
	expect(seen).toEqual({
		other: ["load,loadend", 200, "object"], sync: ["load,loadend", 200, "string"], missing: ["load,loadend", 404, "string"],
		ours: ["load,loadend", 200, "object"], aborted: ["abort,loadend", 0, "string"], same: true
	});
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
