// OData V2: changes made offline, and their sync.
import { expect, test } from "../../counting/page.js";
import { ORDERS_V2, openVault } from "../vault.js";

const order = (n) => `Orders(guid'00000001-0000-4000-8000-${String(n).padStart(12, "0")}')`;
const [FIRST, SECOND, FOURTH] = [order(1), order(2), order(4)];

test.beforeEach(async ({ request }) => {
	expect((await request.post("/test/reset")).status()).toBe(204);
});

async function open(page) {
	const all = await openVault(page, { service: ORDERS_V2 });
	await all.vault.fetch("Orders", { expand: "items,customer" });
	return all;
}

test("V2: create with items, change by MERGE, delete; sync; read again", async ({ page }) => {
	const { vault, online, origin, send, other } = await open(page);
	await online(false);
	const { status, body } = await send("POST", "Orders", { number: 2000, title: "Made offline", pickup: "PT09H30M00S",
		total: "12.50", dueOn: "/Date(1781481600000)/", items: [{ position: 1, product: "Nut" }] });
	expect(status).toBe(201);
	const path = body.d.__metadata.uri.slice(origin.length + ORDERS_V2.length);
	expect(body.d).toMatchObject({ pickup: "PT09H30M00S", dueOn: "/Date(1781481600000)/", total: "12.50" });
	expect((await send("MERGE", FIRST, { title: "Changed offline" })).status).toBe(204);
	expect((await send("POST", SECOND, { title: "tunneled" }, { "X-HTTP-Method": "MERGE" })).status).toBe(204);
	expect((await send("DELETE", FOURTH)).status).toBe(204);
	expect((await send("GET", FIRST)).body.d.title).toBe("Changed offline");
	expect((await send("GET", `${path}/items`)).body.d.results).toMatchObject([{ product: "Nut" }]);
	const link = { customer: { __metadata: { uri: "Customers(1)" } } };
	expect((await send("MERGE", FIRST, link)).status).toBe(501);

	await online(true);
	expect(await vault.sync()).toEqual({ sent: 5, open: 0 });
	expect((await other.get(`${path}?$expand=items`)).body.d).toMatchObject({
		title: "Made offline", pickup: "PT09H30M00S", dueOn: "/Date(1781481600000)/", items: { results: [{ product: "Nut" }] }
	});
	expect((await other.get(FIRST)).body.d.title).toBe("Changed offline");
	expect((await other.get(SECOND)).body.d.title).toBe("tunneled");
	expect((await other.get(FOURTH)).status).toBe(404);
});

test("V2: conflicts wait, a refusal has the server's words", async ({ page }) => {
	const { vault, online, send, other } = await open(page);
	await online(false);
	await send("MERGE", FIRST, { title: "mine" });
	await send("MERGE", SECOND, { status: "far too long" });
	expect((await other.send("MERGE", FIRST, { title: "theirs" })).status).toBeLessThan(300);
	await online(true);
	expect(await vault.sync()).toEqual({ sent: 0, open: 2 });
	expect((await vault.state()).changes).toMatchObject([
		{ state: "conflict", fields: [{ mine: "mine", server: "theirs" }] },
		{ state: "rejected", message: expect.stringMatching(/\w+ \w+/) }
	]);
	await vault.resolve((await vault.state()).changes[0].id, "mine");
	await vault.resolve((await vault.state()).changes[1].id, "server");
	expect(await vault.sync()).toEqual({ sent: 1, open: 0 });
	expect((await other.get(FIRST)).body.d.title).toBe("mine");
});

test("V2: a new customer's number replaces the made-up one in the order", async ({ page }) => {
	const { vault, online, send, other } = await open(page);
	await vault.fetch("Customers");
	await online(false);
	const { body: { d: customer } } = await send("POST", "Customers", { name: "New customer" });
	await send("MERGE", FIRST, { customer_ID: customer.ID });
	expect((await send("GET", `${FIRST}?$expand=customer`)).body.d.customer.name).toBe("New customer");
	await online(true);
	expect(await vault.sync()).toEqual({ sent: 2, open: 0 });
	expect((await other.get(FIRST)).body.d.customer_ID).toBe(7);
});
