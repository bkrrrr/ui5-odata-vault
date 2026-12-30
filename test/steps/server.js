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

Given("the device goes online", () => {}); // it is: for outlines

When("the device goes offline", ({ page }) => goOffline(page));

When("the device is online again", ({ page }) => goOnline(page));

When("the server cannot be reached", ({ page }) => cutServer(page));

When("someone else changes the product of the 1. item of the order {int} to {string}", async ({ request }, number, product) => {
	const draft = "/odata/v4/drafts/", { ID } = await order(request, number), key = (active) => `(ID=${ID},IsActiveEntity=${active})`;
	const send = async (method, path, data) => {
		const answer = await request.fetch(`${draft}${path}`, { method, data, headers: { "If-Match": "*" } });
		expect(answer.ok(), path).toBe(true);
	};
	const { value } = await (await request.get(`${draft}Orders${key(true)}/items?$orderby=position`)).json();
	await send("POST", `Orders${key(true)}/DraftService.draftEdit`, {});
	await send("PATCH", `Items(ID=${value[0].ID},IsActiveEntity=false)`, { product });
	await send("POST", `Orders${key(false)}/DraftService.draftActivate`, {});
});

When("someone else gives the order {int} the title {string}", async ({ request }, number, title) => {
	const { ID, "@odata.etag": etag } = await order(request, number);
	const answer = await request.patch(`${ORDERS}(${ID})`, { headers: { "If-Match": etag }, data: { title } });
	expect(answer.status()).toBe(200);
});

Then("the server has the order {int} with the title {string}", async ({ request }, number, title) => {
	expect((await order(request, number)).title).toBe(title);
});

Then("the server has the order {int} with the items:", async ({ request }, number, table) => {
	const { value } = await (await request.get(`${ORDERS}?$filter=number eq ${number}&$expand=items($orderby=position)`)).json();
	expect(value[0].items.map((i) => ({ Product: i.product, Quantity: String(i.quantity) }))).toEqual(table.hashes());
});

Then("the server has no order {int}", async ({ request }, number) => {
	expect(await order(request, number)).toBeUndefined();
});

const BLACK = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 2"><rect width="2" height="2"/></svg>';

When("I will choose a black image", ({ page }) => {
	page.once("filechooser", (chooser) => chooser.setFiles({ name: "black.svg", mimeType: "image/svg+xml", buffer: Buffer.from(BLACK) }));
});

Then("the server has a black image for {string}", async ({ request }, product) => {
	expect(await (await request.get(`/odata/v4/stock/Stock('${product}')/image`)).text()).toBe(BLACK);
});

Then("the image in the row {string} is black", async ({ page }, name) => {
	const image = page.getByRole("row", { name }).getByRole("img");
	await expect(image).toHaveJSProperty("complete", true);
	const corner = await image.evaluate(async (img) => {
		await img.decode();
		const context = img.ownerDocument.createElement("canvas").getContext("2d");
		context.drawImage(img, 0, 0, 10, 10);
		return [...context.getImageData(0, 0, 1, 1).data];
	});
	expect(corner).toEqual([0, 0, 0, 255]); // the others are circles
});

Then("the image in the row {string} is loaded", async ({ page }, name) => {
	const image = page.getByRole("row", { name }).getByRole("img");
	await expect(image).toBeVisible();
	await image.evaluate((img) => img.decode()); // fails for a broken one
});
