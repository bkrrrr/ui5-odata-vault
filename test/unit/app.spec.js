// The test app in a browser: its views and controller know nothing of the vault.
import { expect, test } from "@playwright/test";
import { button, cutServer, goOffline, loaded, navigate, stored, tag } from "./page.js";

const rows = (page) => page.locator("[id$='orders--table'] tbody tr.sapMListTblRow");
const numbers = async (page) => (await rows(page).locator("td:nth-child(2)").allInnerTexts()).map((t) => t.trim());

test("online the app works as without the vault", async ({ page }) => {
	await page.goto("/app/index.html");
	await expect(page.getByText("Orders (47)")).toBeVisible();
	await expect.poll(() => numbers(page)).toHaveLength(10);
	expect((await numbers(page))[0]).toBe("1000");
	await expect(tag(page)).toBeHidden(); // nothing to say
});

test("what the manifest wants to keep is loaded by itself, and the page says what is there", async ({ page }) => {
	await page.goto("/app/index.html");
	await loaded(page);
	await expect(page.getByRole("row", { name: "/odata/v4/stock/" })).toBeVisible();
	await expect(stored(page, "Orders")).toContainText(/All records.*Synced\D*47\D/);
	await expect(stored(page, "Items")).toContainText(/Loaded with Orders.*Synced\D*69\D/);
	await expect(stored(page, "Customers")).toContainText(/Loaded with Orders.*Synced\D*6\D/);
	await expect(stored(page, "Stock")).toContainText(/All records.*Synced\D*5\D/);
});

test("offline: list, filter, sort, more rows and a detail page from the stored data", async ({ page }) => {
	const errors = [];
	page.on("pageerror", (e) => errors.push(e.message));
	await page.goto("/app/index.html");
	await loaded(page);
	await goOffline(page);
	await expect(page.getByText(/^You are offline\./)).toBeVisible();
	await expect(tag(page)).toHaveText("Offline");
	await navigate(page, "Orders");

	await page.getByRole("searchbox").fill("esk");
	await page.getByRole("searchbox").press("Enter");
	await expect(page.getByText("Orders (14)")).toBeVisible();
	await page.getByRole("searchbox").fill("");
	await page.getByRole("searchbox").press("Enter");
	await expect(page.getByText("Orders (47)")).toBeVisible();
	await page.getByRole("button", { name: "Sort by total" }).click();
	await expect.poll(async () => (await numbers(page))[0]).toBe("1027");
	await page.getByRole("button", { name: /^More/ }).click();
	await expect.poll(() => numbers(page)).toHaveLength(20);

	await rows(page).filter({ hasText: "1043" }).click();
	await expect(page.getByText("Århus")).toBeVisible();
	await expect(page.locator("[id$='order--items'] tbody tr.sapMListTblRow")).toHaveCount(3);
	expect(errors).toEqual([]);
});

test("the app starts without the server, from what an earlier visit fetched", async ({ page }) => {
	await page.goto("/app/index.html");
	await loaded(page);
	await navigate(page, "Orders");
	await cutServer(page);
	await page.reload();
	await expect(page.getByText("Orders (47)")).toBeVisible();
	await expect(tag(page)).toHaveText("Offline");
	await expect.poll(() => numbers(page)).toHaveLength(10);
});

test("choose which records to keep, sync, and remove everything", async ({ page }) => {
	await page.goto("/app/index.html?vault=local");
	await loaded(page);
	await button(stored(page, "Orders"), "Choose Which Records to Keep").click();
	const dialog = page.getByRole("dialog", { name: "Fetch Data" });
	await dialog.getByRole("textbox", { name: "Title" }).fill("Desk");
	await dialog.getByRole("spinbutton", { name: "Order number" }).last().fill("1010");
	await button(dialog, "Fetch").click();
	const chosen = /Order number up to 1010, Title contains "Desk".*Synced\D*3\D/;
	await expect(stored(page, "Orders")).toContainText(chosen);
	await button(page, "Sync Now").click();
	await expect(stored(page, "Orders")).toContainText(chosen);
	await page.reload(); // the choice stays, also when the app loads its data by itself
	await expect(stored(page, "Orders")).toContainText(chosen);
	await navigate(page, "Orders");
	await expect(page.getByText("Orders (3)")).toBeVisible();
	await navigate(page, "Offline Data");
	await button(page, "Remove Offline Data").click();
	await button(page, "Remove").click();
	await expect(stored(page, "Orders")).toContainText("Not loaded yet");
	await expect(stored(page, "Items")).toHaveCount(0);
});

test("a failed sync says why", async ({ page }) => {
	await page.goto("/app/index.html");
	await loaded(page);
	await cutServer(page);
	await button(page, "Sync Now").click();
	await expect(page.getByRole("alertdialog", { name: "Error" })).toContainText("The server cannot be reached");
});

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
