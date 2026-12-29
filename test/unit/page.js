// The test app in a browser. Without the server only its data is missing: the app's own files are on the device.
const ODATA = "**/odata/v4/**";

/** The device loses its network */
export async function goOffline(page) {
	await page.route(ODATA, (route) => route.abort("internetdisconnected"));
	await setOnLine(page, false);
}

export async function goOnline(page) {
	await page.unroute(ODATA);
	await setOnLine(page, true);
}

function setOnLine(page, onLine) {
	return page.evaluate((value) => {
		Object.defineProperty(navigator, "onLine", { value, configurable: true });
		globalThis.dispatchEvent(new Event(value ? "online" : "offline"));
	}, onLine);
}

/** The server cannot be reached, and the browser does not know */
export const cutServer = (page) => page.route(ODATA, (route) => route.abort("connectionrefused"));

export const button = (page, name) => page.getByRole("button", { name, exact: true });
