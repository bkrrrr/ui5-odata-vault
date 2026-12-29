// Two windows of the app, one store. A feature has one page: this is the step library's API with two of them.
import { expect, test } from "@playwright/test";
import { Ui5Page } from "ui5-playwright-gherkin/page";
import { goOffline, goOnline } from "../network.js";

test("two windows see each other's changes and send each of them once", async ({ context, request, baseURL }) => {
	expect((await request.post("/test/reset")).status()).toBe(204);
	const windows = [await context.newPage(), await context.newPage()].map((page) => new Ui5Page(page, { baseURL }));
	const each = async (work) => {
		for (const ui5 of windows) await work(ui5);
	};
	const see = (ui5, text) => ui5.locate(text).find();
	const press = async (ui5, text) => ui5.press(await ui5.locate(text).find({ strict: true }));
	await each((ui5) => ui5.open("/app/index.html#/offline"));
	await each((ui5) => see(ui5, 'the text "Synced" in the row "Orders"'));
	await each((ui5) => goOffline(ui5.page));
	await each((ui5) => press(ui5, '"Orders" at the "navigation"'));

	// at the same moment: neither may overwrite the other's
	await Promise.all(windows.map((ui5) => press(ui5, 'the button "Create"')));
	await each((ui5) => see(ui5, 'the text "2 not sent" at the "navigation"'));

	await Promise.all(windows.map((ui5) => goOnline(ui5.page))); // both start to send
	await each((ui5) => press(ui5, '"Offline Data" at the "navigation"'));
	await each((ui5) => see(ui5, 'the text "49" in the row "Orders"'));
	const { value } = await (await request.get("/odata/v4/orders/Orders?$filter=number eq 2000")).json();
	expect(value).toHaveLength(2);
});
