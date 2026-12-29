// Two windows of the app, one store.
import { expect, test } from "@playwright/test";
import { button, goOffline, goOnline, loaded, navigate, stored, tag } from "../page.js";

const count = async (request, filter) =>
	(await (await request.get(`/odata/v4/orders/Orders?$filter=${filter}`)).json()).value.length;

test("two windows see each other's changes and send each of them once", async ({ context, request }) => {
	expect((await request.post("/test/reset")).status()).toBe(204);
	const [one, two] = [await context.newPage(), await context.newPage()];
	await one.goto("/app/index.html");
	await two.goto("/app/index.html");
	for (const page of [one, two]) await loaded(page);
	for (const page of [one, two]) await goOffline(page);
	for (const page of [one, two]) await navigate(page, "Orders");

	// at the same moment: neither may overwrite the other's
	await Promise.all([one, two].map((page) => button(page, "Create").click()));
	for (const page of [one, two]) await expect(tag(page)).toHaveText("2 not sent");

	await Promise.all([one, two].map(goOnline)); // both start to send
	for (const page of [one, two]) await expect(tag(page)).toBeHidden();
	for (const page of [one, two]) await navigate(page, "Offline Data");
	for (const page of [one, two]) await expect(stored(page, "Orders")).toContainText(/Synced\D*49\D/);
	expect(await count(request, "number eq 2000")).toBe(2);
});
