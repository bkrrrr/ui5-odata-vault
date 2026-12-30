// A service with drafts: an order and its draft are two rows of one set, told apart by IsActiveEntity.
import { expect, test } from "@playwright/test";
import { openVault } from "../vault.js";

const DRAFTS = "/odata/v4/drafts/";
const guid = (kind, n) => `${String(kind).padStart(8, "0")}-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ID = guid(1, 4), ITEM = guid(2, 30); // order 1003: three items, customer 4
const SAVED = `Orders(ID=${ID},IsActiveEntity=true)`, DRAFT = `Orders(ID=${ID},IsActiveEntity=false)`;
const ANY = { "If-Match": "*" };
const byDraft = { name: "drafts", filter: "IsActiveEntity eq false", expand: "items,products" };

test.beforeEach(async ({ request }) => {
	expect((await request.post("/test/reset")).status()).toBe(204);
});

/** A vault for the draft service, and a draft of order 1003 with another customer and another quantity */
async function open(baseURL) {
	const all = await openVault({ baseURL, services: [DRAFTS] });
	const send = (method, path, body, headers) => all.send(method, `${DRAFTS}${path}`, body, headers);
	expect((await send("POST", `${SAVED}/DraftService.draftEdit`, { PreserveChanges: true }, ANY)).status).toBe(201);
	expect((await send("PATCH", DRAFT, { title: "Draft", customer_ID: 2 }, ANY)).status).toBe(200);
	expect((await send("PATCH", `Items(ID=${ITEM},IsActiveEntity=false)`, { quantity: 99 }, ANY)).status).toBe(200);
	const online = (there) => { all.scope.navigator.onLine = there; };
	return { ...all, send, get: (path) => send("GET", path), online };
}

/** The rows of an answer, as far as they are asked for */
const rows = ({ status, body }, fields) => {
	expect(status, JSON.stringify(body)).toBe(200);
	return (body.value ?? [body]).map((row) => fields.map((f) => row[f]));
};

test("drafts and saved rows are kept apart, as on the server", async ({ baseURL }) => {
	const { vault, get, online } = await open(baseURL);
	await vault.fetch("Orders", { expand: "items,products" });
	await vault.fetch("Orders", byDraft);
	await vault.fetch("Customers");
	await vault.fetch("Assortment");
	const requests = [
		["Orders?$orderby=number&$top=5", ["ID", "title", "IsActiveEntity"]],
		["Orders?$filter=number eq 1003", ["ID", "title", "IsActiveEntity"]],
		["Orders?$filter=IsActiveEntity eq false", ["ID", "title", "IsActiveEntity"]],
		// what Fiori elements asks for: my drafts, and saved orders without one
		["Orders?$filter=(IsActiveEntity eq false or SiblingEntity/IsActiveEntity eq null) and number lt 1005&$orderby=number",
			["ID", "title", "IsActiveEntity"]],
		[`${DRAFT}/SiblingEntity`, ["ID", "title", "IsActiveEntity"]], [`${SAVED}/SiblingEntity`, ["ID", "title", "IsActiveEntity"]],
		[SAVED, ["title", "customer_ID"]], [DRAFT, ["title", "customer_ID"]],
		...[SAVED, DRAFT].flatMap((order) => [
			[`${order}/items?$orderby=position`, ["ID", "quantity", "IsActiveEntity"]],
			[`${order}/products?$orderby=product`, ["customer", "product"]],
			[`${order}/customer`, ["ID", "name"]]
		]),
		["Assortment?$filter=customer eq 2&$orderby=product", ["customer", "product"]]
	];
	const all = async () => {
		const answers = [];
		for (const [path, fields] of requests) answers.push([path, rows(await get(path), fields)]);
		answers.push(["count", (await get("Orders/$count")).body]);
		return answers;
	};
	const server = await all();
	expect(new Map(server).get(`${DRAFT}/items?$orderby=position`)[0]).toEqual([ITEM, 99, false]);
	online(false);
	expect(await all()).toEqual(server);
});

test("drafts that were not fetched are an error, not missing", async ({ baseURL }) => {
	const { vault, get, online } = await open(baseURL);
	await vault.fetch("Orders");
	await vault.fetch("Items");
	online(false);
	expect(await get(DRAFT)).toMatchObject({ status: 504 });
	expect((await get("Orders?$filter=SiblingEntity/IsActiveEntity eq null")).status).toBe(504);
	expect((await get(`Orders(ID=${guid(1, 999)},IsActiveEntity=true)`)).status).toBe(404);
	online(true);
	await vault.fetch("Orders", { ...byDraft, expand: "" });
	online(false);
	expect((await get(DRAFT)).status).toBe(200);
	expect((await get(DRAFT.replace(ID, guid(1, 5)))).status).toBe(404);
	expect((await get(`${DRAFT}/items`)).status).toBe(504);
	expect(rows(await get(`${SAVED}/items`), ["IsActiveEntity"])).toEqual([[true], [true], [true]]);
});

test("another customer in the draft: its products are not the old ones", async ({ baseURL }) => {
	const { vault, send, get, online } = await open(baseURL);
	await vault.fetch("Orders", { expand: "items,products" });
	await vault.fetch("Orders", byDraft);
	await vault.fetch("Assortment");
	online(false);
	const products = `${DRAFT}/products?$orderby=product`, fields = ["customer", "product"];
	expect(rows(await get(products), fields)).toEqual([[2, "Part 2"], [2, "Part 3"]]);
	// the same value again changes nothing
	expect((await send("PATCH", DRAFT, { customer_ID: 2 })).status).toBe(200);
	expect((await get(products)).status).toBe(200);

	expect((await send("PATCH", DRAFT, { customer_ID: 3 })).status).toBe(200);
	expect(await get(products)).toMatchObject({ status: 504, body: { error: { message:
		"Not in the offline data: Orders/products of a changed record. Only the server knows what belongs to it now" } } });
	expect((await get(`${DRAFT}/items`)).body.value).toHaveLength(3);
	expect((await get(`${SAVED}/products`)).body.value).toHaveLength(2);
	expect(rows(await get("Assortment?$filter=customer eq 3&$orderby=product"), fields)).toEqual([[3, "Part 3"], [3, "Part 4"]]);

	online(true);
	expect(await vault.sync()).toEqual({ sent: 1, open: 0 });
	expect(rows(await get(DRAFT), ["customer_ID"])).toEqual([[3]]);
	online(false);
	expect(rows(await get(products), fields)).toEqual([[3, "Part 3"], [3, "Part 4"]]);
});

test("a new item in a draft made offline reaches the draft, not the saved order", async ({ baseURL }) => {
	const { vault, send, get, online } = await open(baseURL);
	await vault.fetch("Orders", { expand: "items" });
	await vault.fetch("Orders", { ...byDraft, expand: "items" });
	online(false);
	expect((await send("POST", `${DRAFT}/items`, { product: "Part 2", position: 90 })).status).toBe(201);
	const count = async (order) => (await get(`${order}/items`)).body.value.length;
	expect([await count(DRAFT), await count(SAVED)]).toEqual([4, 3]);
	online(true);
	expect(await vault.sync()).toEqual({ sent: 1, open: 0 });
	expect([await count(DRAFT), await count(SAVED)]).toEqual([4, 3]);
});
