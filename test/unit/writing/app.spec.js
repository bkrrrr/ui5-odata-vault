// Writing in the test app, offline and back again, with the vault's buttons.
import { expect, test } from "@playwright/test";
import { button, cutServer, goOffline, goOnline } from "../page.js";

const row = (page, text) => page.locator("[id$='orders--table'] tbody tr.sapMListTblRow").filter({ hasText: text });
const title = (page) => page.getByRole("textbox", { name: "Title" });

test.beforeEach(async ({ page, request }) => {
	expect((await request.post("/test/reset")).status()).toBe(204);
	await page.goto("/app/index.html");
	await expect(page.getByText("Orders (47)")).toBeVisible();
	await button(page, "Fetch").click();
	await expect(page.getByText("Orders: 47", { exact: true })).toBeVisible();
	await button(page, "Fetch Stock").click();
	await expect(page.getByText("Stock: 5", { exact: true })).toBeVisible();
});

async function changeTitle(page, number, text) {
	await row(page, number).click();
	await title(page).fill(text);
	await title(page).press("Enter");
}
const back = (page) => button(page, "Back").click();

test("create, change and delete offline, reload the page, then sync", async ({ page, request }) => {
	const errors = [];
	page.on("pageerror", (e) => errors.push(e.message));
	await goOffline(page);
	await button(page, "Create").click();
	await expect(row(page, "New order")).toHaveCount(1);
	await expect(button(page, "Changes (1)")).toBeVisible();
	await changeTitle(page, "1001", "Changed offline");
	await expect(button(page, "Changes (2)")).toBeVisible();
	await back(page);
	await row(page, "1002").click();
	await button(page, "Delete").click();
	await expect(button(page, "Changes (3)")).toBeVisible();
	await expect(row(page, "1002")).toHaveCount(0);
	await expect(page.getByText(/^Offline · Data from .* · 3 not sent$/)).toBeVisible();

	await goOnline(page);
	await page.reload();
	await expect(row(page, "Changed offline")).toHaveCount(1);
	await button(page, "Changes (3)").click();
	const dialog = page.getByRole("dialog", { name: "Unsent Changes" });
	await expect(dialog.getByRole("listitem")).toHaveCount(3);
	await expect(dialog.getByRole("heading", { name: "New: New order (Orders)" })).toBeVisible();
	await expect(dialog.getByText("Title: Changed offline", { exact: true })).toBeVisible();
	await button(dialog, "Sync").click();
	await expect(dialog.getByText("All changes are sent")).toBeVisible();
	await button(dialog, "Close").click();
	await expect(button(page, "Changes (0)")).toBeVisible();
	const { value } = await (await request.get("/odata/v4/orders/Orders?$filter=number in (1001,1002,2000)&$orderby=number")).json();
	expect(value.map((o) => o.title)).toEqual(["Changed offline", "New order"]);
	expect(errors).toEqual([]);
});

test("a conflict is shown after the sync, and one press decides", async ({ page, request }) => {
	await goOffline(page);
	await changeTitle(page, "1001", "mine");
	await back(page);
	await expect(button(page, "Changes (1)")).toBeVisible();
	const url = "/odata/v4/orders/Orders(00000001-0000-4000-8000-000000000002)";
	const etag = (await (await request.get(url)).json())["@odata.etag"];
	expect((await request.patch(url, { headers: { "If-Match": etag }, data: { title: "theirs" } })).status()).toBe(200);

	await goOnline(page);
	await button(page, "Sync").click();
	const dialog = page.getByRole("dialog", { name: "Unsent Changes" });
	await expect(dialog.getByText("Title: mine (server: theirs)", { exact: true })).toBeVisible();
	await button(dialog, "Keep Mine").click();
	await expect(dialog.getByText("Not sent yet")).toBeVisible();
	await button(dialog, "Sync").click();
	await expect(dialog.getByText("All changes are sent")).toBeVisible();
	expect((await (await request.get(url)).json()).title).toBe("mine");
});

test("the services come from the manifest: both models work offline", async ({ page }) => {
	const stock = page.locator("[id$='orders--stock'] tbody tr.sapMListTblRow");
	await expect(stock).toHaveCount(3);
	await goOffline(page);
	await button(page, "Changes (0)").click(); // the dialog works without changes too
	await button(page.getByRole("dialog", { name: "Unsent Changes" }), "Close").click();
	await goOnline(page);
	await cutServer(page);
	await page.reload();
	await expect(stock).toHaveCount(3);
	await expect(stock.first()).toContainText("Part 0");
});
