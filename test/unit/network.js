// The network of a page. Without the server only its data is missing: the app's own files are on the device.
const ODATA = /^https?:\/\/[^/]+\/odata\//;
const noNetwork = (route) => route.abort("internetdisconnected");
const noServer = (route) => route.abort("connectionrefused");

/** The device loses its network */
export async function goOffline(page) {
	await page.route(ODATA, noNetwork);
	await setOnLine(page, false);
}

export async function goOnline(page) {
	for (const broken of [noNetwork, noServer]) await page.unroute(ODATA, broken);
	await setOnLine(page, true);
}

function setOnLine(page, onLine) {
	return page.evaluate((value) => {
		Object.defineProperty(navigator, "onLine", { value, configurable: true });
		globalThis.dispatchEvent(new Event(value ? "online" : "offline"));
	}, onLine);
}

/** The server cannot be reached, and the browser does not know */
export const cutServer = (page) => page.route(ODATA, noServer);

/**
 * What happens to each request on its way to the server.
 * @param {import("@playwright/test").Page} page
 * @param {(request: { method: string, url: string, headers: Record<string, string>, body: string },
 *   pass: () => Promise<{ response: import("@playwright/test").APIResponse }>) => any} answer  pass: asks the server;
 *   the result is what the page gets, as of route.fulfill, or null: the connection breaks
 * @returns {Promise<() => Promise<void>>}  ends it
 */
export async function intercept(page, answer, pattern = ODATA) {
	const handler = async (route) => {
		const request = route.request();
		const result = await answer({ method: request.method(), url: request.url(), headers: request.headers(), body: request.postData() ?? "" },
			async () => ({ response: await route.fetch() }));
		await (result ? route.fulfill(result) : route.abort("connectionreset"));
	};
	await page.route(pattern, handler);
	return () => page.unroute(pattern, handler);
}
