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

const start = (page) => page.coverage.startJSCoverage({ resetOnNavigation: false });

async function save(page) {
	const scripts = (await page.coverage.stopJSCoverage()).map((script) => ({ ...script, url: sourceOf(script.url) }));
	const ours = scripts.filter(({ url }) => url);
	if (ours.length) await reportOf().add(ours);
}

/** The browser forgets what a page counted when it loads the next one: it is saved before */
export async function startCounting(page) {
	if (!isCounting) return;
	await start(page);
	for (const load of ["goto", "reload"]) {
		const original = page[load].bind(page);
		page[load] = async (...args) => {
			await save(page);
			await start(page);
			return original(...args);
		};
	}
}

export async function saveCounts(page) {
	if (isCounting) await save(page);
}

export const test = base.extend({
	page: async ({ page }, use) => {
		await startCounting(page);
		await use(page);
		await saveCounts(page);
	},
	/** Another window of the same browser */
	secondPage: async ({ context }, use) => {
		const page = await context.newPage();
		await startCounting(page);
		await use(page);
		await saveCounts(page);
	}
});
export { expect } from "@playwright/test";
