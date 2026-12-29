// Writing in the test app, offline and back again: the changes are sent by themselves.
import { expect, test } from "@playwright/test";
import { button, cutServer, goOffline, goOnline, loaded, navigate, stored, tab, tag, unsent } from "../page.js";

const row = (page, text) => page.locator("[id$='orders--table'] tbody tr.sapMListTblRow").filter({ hasText: text });
const title = (page) => page.getByRole("textbox", { name: "Title" });
const field = (page, name) => page.locator("[id$='offlineChange--fields'] tbody tr.sapMListTblRow").filter({ hasText: name });
const FIRST = "/odata/v4/orders/Orders(00000001-0000-4000-8000-000000000002)";

test.beforeEach(async ({ page, request }) => {
	expect((await request.post("/test/reset")).status()).toBe(204);
	await page.goto("/app/index.html");
	await loaded(page);
	await navigate(page, "Orders");
	await expect(page.getByText("Orders (47)")).toBeVisible();
});

async function changeTitle(page, number, text) {
	await row(page, number).click();
	await title(page).fill(text);
	await title(page).press("Enter");
}
const back = (page) => button(page, "Back").click();

test("create, change and delete offline, reload the page, and all is sent once online", async ({ page, request }) => {
	const errors = [];
	page.on("pageerror", (e) => errors.push(e.message));
	await goOffline(page);
	await button(page, "Create").click();
	await expect(row(page, "New order")).toHaveCount(1);
	await expect(tag(page)).toHaveText("1 not sent");
	await changeTitle(page, "1001", "Changed offline");
	await expect(tag(page)).toHaveText("2 not sent");
	await back(page);
	await row(page, "1002").click();
	await button(page, "Delete").click();
	await expect(tag(page)).toHaveText("3 not sent");
	await expect(row(page, "1002")).toHaveCount(0);

	await cutServer(page); // stays away after the reload
	await page.reload();
	await expect(row(page, "Changed offline")).toHaveCount(1);
	await navigate(page, "Offline Data");
	await expect(stored(page, "Orders")).toContainText("3 not sent");
	await tab(page, "Changes");
	await expect(unsent(page)).toHaveCount(3);
	await expect(unsent(page).filter({ hasText: "New order" })).toContainText(/Orders.*Created.*Not sent yet/);
	await unsent(page).filter({ hasText: "Changed offline" }).click();
	await expect(field(page, "Title")).toHaveText(/Title\s*Changed offline\s*desk lamp/);

	await goOnline(page); // the change on the page is sent: back to the list
	await expect(page.getByText("All changes are sent")).toBeVisible();
	await expect(tag(page)).toBeHidden();
	const { value } = await (await request.get("/odata/v4/orders/Orders?$filter=number in (1001,1002,2000)&$orderby=number")).json();
	expect(value.map((o) => o.title)).toEqual(["Changed offline", "New order"]);
	expect(errors).toEqual([]);
});

test("a conflict is shown, and its page decides", async ({ page, request }) => {
	await goOffline(page);
	await changeTitle(page, "1001", "mine");
	await expect(tag(page)).toHaveText("1 not sent");
	const etag = (await (await request.get(FIRST)).json())["@odata.etag"];
	expect((await request.patch(FIRST, { headers: { "If-Match": etag }, data: { title: "theirs" } })).status()).toBe(200);

	await goOnline(page);
	await expect(tag(page)).toHaveText("1 to decide");
	await navigate(page, "Offline Data");
	await expect(unsent(page)).toContainText("Conflict"); // the tab with the decision comes first
	await unsent(page).click();
	await expect(page.getByText("Someone else has changed this record in the meantime.")).toBeVisible();
	await expect(field(page, "Title")).toHaveText(/Title\s*mine\s*theirs/);
	await button(page, "Keep Mine").click();
	await expect(page.getByText("All changes are sent")).toBeVisible();
	expect((await (await request.get(FIRST)).json()).title).toBe("mine");
});

test("the app shows the server's value after a decision for it", async ({ page, request }) => {
	await goOffline(page);
	await changeTitle(page, "1001", "mine");
	await expect(tag(page)).toHaveText("1 not sent");
	const etag = (await (await request.get(FIRST)).json())["@odata.etag"];
	expect((await request.patch(FIRST, { headers: { "If-Match": etag }, data: { title: "theirs" } })).status()).toBe(200);
	await goOnline(page);
	await expect(tag(page)).toHaveText("1 to decide");
	await navigate(page, "Offline Data");
	await unsent(page).click();
	await button(page, "Take the Server's").click();
	await expect(tag(page)).toBeHidden();
	await navigate(page, "Orders");
	await expect(row(page, "1001")).toContainText("theirs");
});

test("the services come from the manifest: both models work offline", async ({ page }) => {
	const stock = page.locator("[id$='stock--stock'] tbody tr.sapMListTblRow");
	await navigate(page, "Stock");
	await expect(stock).toHaveCount(3);
	await cutServer(page);
	await page.reload();
	await expect(stock).toHaveCount(3);
	await expect(stock.first()).toContainText("Part 0");
});
