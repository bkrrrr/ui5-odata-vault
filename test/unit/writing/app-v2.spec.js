// The test app with an OData V2 model: the same vault, the same buttons.
import { expect, test } from "@playwright/test";
import { button, goOffline, goOnline } from "../page.js";

const rows = (page) => page.locator("[id$='orders--table'] tbody tr.sapMListTblRow");
const titleOf = (page, number) => rows(page).filter({ hasText: number }).getByRole("textbox");

test("V2: fetch with filter, then search, change, create and delete offline, and sync", async ({ page, request }) => {
	const errors = [];
	page.on("pageerror", (e) => errors.push(e.message));
	expect((await request.post("/test/reset")).status()).toBe(204);
	await page.goto("/app/v2.html");
	await expect(page.getByText("Orders (47)")).toBeVisible();
	await button(page, "Fetch").click();
	const dialog = page.getByRole("dialog", { name: "Fetch Data" });
	await dialog.getByRole("spinbutton", { name: "Order number" }).last().fill("1015");
	await button(dialog, "Fetch").click();
	await expect(page.getByText(/^Online · Data from /)).toBeVisible();
	await goOffline(page);

	await page.getByRole("searchbox").fill("esk");
	await page.getByRole("searchbox").press("Enter");
	await expect(page.getByText("Orders (5)")).toBeVisible();
	await expect(rows(page).filter({ hasText: "1001" })).toContainText("Customer E");
	await expect(rows(page).filter({ hasText: "1001" })).toContainText("Feb 15, 2026");
	await titleOf(page, "1001").fill("My desk");
	await button(page, "Save").click();
	await expect(button(page, "Changes (1)")).toBeVisible();
	await rows(page).filter({ hasText: "1009" }).getByRole("radio").click();
	await button(page, "Delete").click();
	await expect(button(page, "Changes (2)")).toBeVisible();
	await page.getByRole("searchbox").fill("");
	await page.getByRole("searchbox").press("Enter");
	await button(page, "Create").click();
	await expect(page.getByText("Orders (16)")).toBeVisible();

	await goOnline(page);
	await button(page, "Sync").click();
	await expect(button(page, "Changes (0)")).toBeVisible();
	await expect(page.getByText("Orders (47)")).toBeVisible();
	await expect(titleOf(page, "1001")).toHaveValue("My desk");
	const { value } = await (await request.get("/odata/v4/orders/Orders?$filter=number in (1001,1009,2000)&$orderby=number")).json();
	expect(value.map((o) => o.title)).toEqual(["My desk", "New order"]);
	expect(errors).toEqual([]);
});
