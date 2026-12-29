import { expect } from "@playwright/test";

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

/** Opens one of the app's pages with its side navigation */
export const navigate = (page, name) => page.locator(".sapTntNLI").filter({ hasText: name }).click();

/** The row of an entity set on the page "Offline Data" */
export const stored = (page, set) => page.locator("[id$='--sets'] tr.sapMListTblRow").filter({ hasText: new RegExp(`^\\s*${set}`) });

/** The rows of the changes that are not sent yet, on the same page */
export const unsent = (page) => page.locator("[id$='--changes'] tbody tr.sapMListTblRow");

/** Opens one of the tabs of the page "Offline Data" */
export const tab = (page, name) => page.getByRole("tab", { name: new RegExp(`^${name}`) }).click();

/** What the side navigation says next to "Offline Data" */
export const tag = (page) => page.locator(".sapTntNLI .sapMObjStatusText");

/** Waits until the app has loaded what its manifest says; stays on the page "Offline Data" */
export async function loaded(page) {
	await navigate(page, "Offline Data");
	await expect(stored(page, "Orders")).toContainText("Synced");
}
