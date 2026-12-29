// Writing in the test app, offline and back again, with the vault's buttons.
import { expect, test } from "@playwright/test";

const button = (page, name) => page.getByRole("button", { name, exact: true });
const row = (page, text) => page.locator("[id$='orders--orders'] tbody tr.sapMListTblRow").filter({ hasText: text });
const title = (page) => page.getByRole("textbox", { name: "Title" });

test.beforeEach(async ({ page, request }) => {
	expect((await request.post("/test/reset")).status()).toBe(204);
	await page.goto("/app/index.html");
	await expect(page.getByText("Orders (47)")).toBeVisible();
	await button(page, "Fetch").click();
	await expect(page.getByText("47 orders kept")).toBeVisible();
	await button(page, "Fetch Stock").click();
	await expect(button(page, "Fetch Stock")).toBeEnabled();
});

async function changeTitle(page, number, text) {
	await row(page, number).click();
	await title(page).fill(text);
	await title(page).press("Enter");
}
const back = (page) => button(page, "Back").click();

test("create, change and delete offline, reload the page, then sync", async ({ page, request, context }) => {
	const errors = [];
	page.on("pageerror", (e) => errors.push(e.message));
	await context.setOffline(true);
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

	await context.setOffline(false);
	await page.reload();
	await expect(row(page, "Changed offline")).toHaveCount(1);
	await button(page, "Changes (3)").click();
	const dialog = page.getByRole("dialog", { name: "Unsent Changes" });
	await expect(dialog.getByRole("listitem")).toHaveCount(3);
	await expect(dialog.getByText("New: New order (Orders)")).toBeVisible();
	await expect(dialog.getByText("Title: Changed offline")).toBeVisible();
	await button(dialog, "Sync").click();
	await expect(dialog.getByText("All changes are sent")).toBeVisible();
	await button(dialog, "Close").click();
	await expect(button(page, "Changes (0)")).toBeVisible();
	const { value } = await (await request.get("/odata/v4/orders/Orders?$filter=number in (1001,1002,2000)&$orderby=number")).json();
	expect(value.map((o) => o.title)).toEqual(["Changed offline", "New order"]);
	expect(errors).toEqual([]);
});

test("a conflict is shown after the sync, and one press decides", async ({ page, request, context }) => {
	await context.setOffline(true);
	await changeTitle(page, "1001", "mine");
	await back(page);
	await expect(button(page, "Changes (1)")).toBeVisible();
	const url = "/odata/v4/orders/Orders(00000001-0000-4000-8000-000000000002)";
	const etag = (await (await request.get(url)).json())["@odata.etag"];
	expect((await request.patch(url, { headers: { "If-Match": etag }, data: { title: "theirs" } })).status()).toBe(200);

	await context.setOffline(false);
	await button(page, "Sync").click();
	const dialog = page.getByRole("dialog", { name: "Unsent Changes" });
	await expect(dialog.getByText("Title: mine (server: theirs)")).toBeVisible();
	await button(dialog, "Keep Mine").click();
	await expect(dialog.getByText("Not sent yet")).toBeVisible();
	await button(dialog, "Sync").click();
	await expect(dialog.getByText("All changes are sent")).toBeVisible();
	expect((await (await request.get(url)).json()).title).toBe("mine");
});

test("the services come from the manifest: both models work offline", async ({ page, context }) => {
	const stock = page.locator("[id$='--stock'] tbody tr.sapMListTblRow");
	await expect(stock).toHaveCount(3);
	await context.setOffline(true);
	await button(page, "Changes (0)").click(); // the dialog works without changes too
	await button(page.getByRole("dialog", { name: "Unsent Changes" }), "Close").click();
	await page.evaluate(() => globalThis.sap.ui.require("sap/ui/core/Component").registry
		.filter((c) => c.isA("shop.orders.Component"))[0].getModel("stock").refresh());
	await expect(stock).toHaveCount(3);
	await expect(stock.first()).toContainText("Part 0");
});
