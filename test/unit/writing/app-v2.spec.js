// The test app with an OData V2 model: the same vault, the same view.
import { expect, test } from "@playwright/test";
import { button, goOffline, goOnline, loaded, navigate, stored, tag } from "../page.js";

const rows = (page) => page.locator("[id$='orders--table'] tbody tr.sapMListTblRow");
const titleOf = (page, number) => rows(page).filter({ hasText: number }).getByRole("textbox");

test("V2: choose records, then search, change, create and delete offline; all is sent once online", async ({ page, request }) => {
	const errors = [];
	page.on("pageerror", (e) => errors.push(e.message));
	expect((await request.post("/test/reset")).status()).toBe(204);
	await page.goto("/app/v2.html");
	await loaded(page);
	await button(stored(page, "Orders"), "Choose Which Records to Keep").click();
	const dialog = page.getByRole("dialog", { name: "Fetch Data" });
	await dialog.getByRole("spinbutton", { name: "Order number" }).last().fill("1015");
	await button(dialog, "Fetch").click();
	await expect(stored(page, "Orders")).toContainText(/up to 1015.*Synced\D*16\D/);
	await goOffline(page);
	await navigate(page, "Orders");

	await page.getByRole("searchbox").fill("esk");
	await page.getByRole("searchbox").press("Enter");
	await expect(page.getByText("Orders (5)")).toBeVisible();
	await expect(rows(page).filter({ hasText: "1001" })).toContainText("Customer E");
	await expect(rows(page).filter({ hasText: "1001" })).toContainText("Feb 15, 2026");
	await titleOf(page, "1001").fill("My desk");
	await button(page, "Save").click();
	await expect(tag(page)).toHaveText("1 not sent");
	await rows(page).filter({ hasText: "1009" }).getByRole("radio").click();
	await button(page, "Delete").click();
	await expect(tag(page)).toHaveText("2 not sent");
	await page.getByRole("searchbox").fill("");
	await page.getByRole("searchbox").press("Enter");
	await button(page, "Create").click();
	await expect(page.getByText("Orders (16)")).toBeVisible();

	await goOnline(page);
	await expect(tag(page)).toBeHidden();
	await expect(page.getByText("Orders (47)")).toBeVisible();
	await expect(titleOf(page, "1001")).toHaveValue("My desk");
	const { value } = await (await request.get("/odata/v4/orders/Orders?$filter=number in (1001,1009,2000)&$orderby=number")).json();
	expect(value.map((o) => o.title)).toEqual(["My desk", "New order"]);
	expect(errors).toEqual([]);
});
