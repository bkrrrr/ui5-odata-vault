// The test app in a browser: its views and controller know nothing of the vault.
import { expect, test } from "@playwright/test";

const rows = (page) => page.locator("[id$='orders--orders'] tbody tr.sapMListTblRow");
const numbers = async (page) => (await rows(page).locator("td:nth-child(2)").allInnerTexts()).map((t) => t.trim());
const button = (page, name) => page.getByRole("button", { name, exact: true });

/** The server is gone, but the app's own files still come (in a packaged app they are on the device) */
const cutServer = (page) => page.route("**/odata/v4/**", (route) => route.abort("connectionrefused"));

async function fetchOrders(page) {
	await button(page, "Fetch").click();
	await expect(page.getByText("47 orders kept")).toBeVisible();
}

for (const file of ["plain.html", "index.html"]) {
	test(`online the app works the same: ${file}`, async ({ page }) => {
		await page.goto(`/app/${file}`);
		await expect(page.getByText("Orders (47)")).toBeVisible();
		await expect.poll(() => numbers(page)).toHaveLength(10);
		expect((await numbers(page))[0]).toBe("1000");
	});
}

test("offline: list, filter, sort, more rows and a detail page from the stored data", async ({ page, context }) => {
	const errors = [];
	page.on("pageerror", (e) => errors.push(e.message));
	await page.goto("/app/index.html");
	await expect(page.getByText("Orders (47)")).toBeVisible();
	await fetchOrders(page);
	await context.setOffline(true);
	await expect(page.getByText(/^Offline · Data from /)).toBeVisible();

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
	await expect(page.getByText("Customer E, Århus")).toBeVisible();
	await expect(page.locator("[id$='--items'] li")).toHaveCount(3);
	expect(errors).toEqual([]);
});

test("the app starts without the server, from what an earlier visit fetched", async ({ page }) => {
	await page.goto("/app/index.html");
	await fetchOrders(page);
	await cutServer(page);
	await page.reload();
	await expect(page.getByText("Orders (47)")).toBeVisible();
	await expect(page.getByText(/^Offline · Data from /)).toBeVisible();
	await expect.poll(() => numbers(page)).toHaveLength(10);
});

test("fetch with filter, update and reset", async ({ page }) => {
	await page.goto("/app/index.html?vault=local");
	await button(page, "Fetch with Filter").click();
	const dialog = page.getByRole("dialog", { name: "Fetch Data" });
	await dialog.getByRole("textbox", { name: "Title" }).fill("Desk");
	await dialog.getByRole("spinbutton", { name: "Order number" }).last().fill("1010");
	await button(dialog, "Fetch").click();
	await expect(page.getByText("3 orders kept")).toBeVisible();
	await button(page, "Update").click();
	await expect(page.getByText("3 orders kept")).toBeVisible();
	await button(page, "Reset").click();
	await button(page, "Remove").click();
	await expect(page.getByText(/· No offline data$/)).toBeVisible();
});

test("a failed fetch says why", async ({ page }) => {
	await page.goto("/app/index.html");
	await expect(page.getByText("Orders (47)")).toBeVisible();
	await cutServer(page);
	await button(page, "Fetch").click();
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
