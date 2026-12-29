// Two windows of the app, one store.
import { expect, test } from "@playwright/test";
import { button, goOffline, goOnline } from "../page.js";

const count = async (request, filter) =>
	(await (await request.get(`/odata/v4/orders/Orders?$filter=${filter}`)).json()).value.length;

test("two windows see each other's changes and send each of them once", async ({ context, request }) => {
	expect((await request.post("/test/reset")).status()).toBe(204);
	const [one, two] = [await context.newPage(), await context.newPage()];
	await one.goto("/app/index.html");
	await two.goto("/app/index.html");
	await button(one, "Fetch").click();
	for (const page of [one, two]) await expect(page.getByText("Orders: 47", { exact: true })).toBeVisible();
	for (const page of [one, two]) await goOffline(page);

	// at the same moment: neither may overwrite the other's
	await Promise.all([one, two].map((page) => button(page, "Create").click()));
	for (const page of [one, two]) await expect(button(page, "Changes (2)")).toBeVisible();

	for (const page of [one, two]) await goOnline(page);
	await Promise.all([one, two].map((page) => button(page, "Sync").click()));
	for (const page of [one, two]) await expect(button(page, "Changes (0)")).toBeVisible();
	for (const page of [one, two]) await expect(page.getByText("Orders: 49", { exact: true })).toBeVisible();
	expect(await count(request, "number eq 2000")).toBe(2);
});
