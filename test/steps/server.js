// What the step library cannot know: the network, what happens on the server, and whether an image really came.
import { expect } from "@playwright/test";
import { Given, Then, When } from "ui5-playwright-gherkin";
import { cutServer, goOffline, goOnline } from "../unit/network.js";

const ORDERS = "/odata/v4/orders/Orders";

async function order(request, number) {
	const { value } = await (await request.get(`${ORDERS}?$filter=number eq ${number}`)).json();
	return value[0];
}

Given("the server has its sample data", async ({ request }) => {
	expect((await request.post("/test/reset")).status()).toBe(204);
});

When("the device goes offline", ({ page }) => goOffline(page));

When("the device is online again", ({ page }) => goOnline(page));

When("the server cannot be reached", ({ page }) => cutServer(page));

When("someone else gives the order {int} the title {string}", async ({ request }, number, title) => {
	const { ID, "@odata.etag": etag } = await order(request, number);
	const answer = await request.patch(`${ORDERS}(${ID})`, { headers: { "If-Match": etag }, data: { title } });
	expect(answer.status()).toBe(200);
});

Then("the server has the order {int} with the title {string}", async ({ request }, number, title) => {
	expect((await order(request, number)).title).toBe(title);
});

Then("the server has no order {int}", async ({ request }, number) => {
	expect(await order(request, number)).toBeUndefined();
});

Then("the image in the row {string} is loaded", async ({ page }, name) => {
	const image = page.getByRole("row", { name }).getByRole("img");
	await expect(image).toBeVisible();
	await image.evaluate((img) => img.decode()); // fails for a broken one
});
