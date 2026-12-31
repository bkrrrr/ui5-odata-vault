// Counts in the browser which of our code runs, for `npm run coverage`. Otherwise nothing happens here.
import { test as base } from "@playwright/test";
import { reportOf } from "./report.js";

const ROOT = new URL("../../", import.meta.url);
const isCounting = !!process.env.NODE_V8_COVERAGE;

/** The source file behind an address, if it is one of ours: see server.js and record.spec.js */
function sourceOf(url) {
	const path = URL.canParse(url) ? new URL(url).pathname : "";
	const inLibrary = path.startsWith("/resources/ui5/odata/vault/") ? path.replace("/resources/", "/ui5/src/") : path;
	return /^\/(?:ui5\/src|src\/record)\//.test(inLibrary) ? new URL(inLibrary.slice(1), ROOT).href : null;
}

export async function startCounting(page) {
	if (isCounting) await page.coverage.startJSCoverage({ resetOnNavigation: false });
}

export async function saveCounts(page) {
	if (!isCounting) return;
	const scripts = (await page.coverage.stopJSCoverage()).map((script) => ({ ...script, url: sourceOf(script.url) }));
	const ours = scripts.filter(({ url }) => url);
	if (ours.length) await reportOf().add(ours);
}

export const test = base.extend({
	page: async ({ page }, use) => {
		await startCounting(page);
		await use(page);
		await saveCounts(page);
	}
});
export { expect } from "@playwright/test";
