// Changes made offline, and what becomes of them when they are sent to a real service.
import { expect, test } from "../../counting/page.js";
import { ORDERS, STOCK, guid, multipart, openVault, stored } from "../vault.js";

const FIRST = guid(1, 1), SECOND = guid(1, 2), FOURTH = guid(1, 4); // orders 1000 (no items), 1001 (one), 1003 (three)

test.beforeEach(async ({ request }) => {
	expect((await request.post("/test/reset")).status()).toBe(204);
});

/** A vault with all orders */
async function openOrders(page, options) {
	const all = await openVault(page, options);
	await all.vault.fetch("Orders", { expand: "items,customer" });
	return all;
}

test("create, change and delete offline: seen at once, on the server after the sync", async ({ page }) => {
	const { vault, send, get, other, online } = await openOrders(page);
	await online(false);
	const created = await send("POST", "Orders", { number: 2000, title: "Made offline" });
	expect(created).toMatchObject({ status: 201, body: { number: 2000, title: "Made offline", status: null } });
	expect((await send("PATCH", `Orders(${FIRST})`, { title: "Changed offline" })).body.title).toBe("Changed offline");
	expect((await send("DELETE", `Orders(${FOURTH})`)).status).toBe(204);
	expect((await get("Orders/$count")).body).toBe("47");
	expect((await get(`Orders(${FOURTH})`)).status).toBe(404);
	expect((await get("Orders?$filter=contains(title,'offline')&$select=number&$orderby=number")).body.value.map((o) => o.number))
		.toEqual([1000, 2000]);
	expect(await vault.state()).toMatchObject({ pending: 3, conflicts: 0, changes: [
		{ set: "Orders", kind: "create", title: "Made offline", state: "pending" },
		{ kind: "update", fields: [{ name: "title", label: "Title", mine: "Changed offline", server: "Desk" }] },
		{ kind: "delete" }
	] });

	await online(true);
	expect(await vault.sync()).toEqual({ sent: 3, open: 0 });
	expect((await other.get(`Orders(${created.body.ID})`)).body.title).toBe("Made offline");
	expect((await other.get(`Orders(${FIRST})`)).body.title).toBe("Changed offline");
	expect((await other.get(`Orders(${FOURTH})`)).status).toBe(404);
	expect(await vault.state()).toMatchObject({ pending: 0, sets: [{ set: "Orders", rows: 47 }, { with: "Orders" }, { with: "Orders" }] });
	await online(false);
	expect((await get(`Orders(${FIRST})`)).body.title).toBe("Changed offline");
});

test("changes of the same record become one; a new record that is deleted again leaves nothing", async ({ page }) => {
	const { vault, send, other, online } = await openOrders(page);
	await online(false);
	const { body: created } = await send("POST", "Orders", { number: 2000 });
	await send("PATCH", `Orders(${created.ID})`, { title: "First" });
	await send("PATCH", `Orders(${created.ID})`, { title: "Second" });
	expect((await vault.state()).changes).toMatchObject([{ kind: "create", title: "Second" }]);
	const { body: gone } = await send("POST", "Orders", { number: 2001 });
	await send("POST", `Orders(${gone.ID})/items`, { product: "Screw" });
	await send("DELETE", `Orders(${gone.ID})`);
	await send("PATCH", `Orders(${FIRST})`, { title: "x" });
	await send("DELETE", `Orders(${FIRST})`);
	expect((await vault.state()).changes.map((c) => c.kind)).toEqual(["create", "delete"]);
	await online(true);
	await vault.sync();
	expect((await other.get(`Orders(${created.ID})`)).body.title).toBe("Second");
	expect((await other.get(`Orders(${gone.ID})`)).status).toBe(404);
	expect((await other.get("Orders/$count")).body).toBe("47");
});

test("items: made in a stored order, in a new one, and all at once", async ({ page }) => {
	const { vault, send, get, other, online } = await openOrders(page);
	await online(false);
	const items = async (from, id) => (await from.get(`Orders(${id})/items?$orderby=position`)).body.value.map((i) => i.product);
	await send("POST", `Orders(${FIRST})/items`, { position: 1, product: "Screw" });
	const { body: one } = await send("POST", "Orders", { number: 2000 });
	await send("POST", `Orders(${one.ID})/items`, { position: 1, product: "Nail" });
	const { body: deep } = await send("POST", "Orders", { number: 2001,
		items: [{ position: 1, product: "Nut" }, { position: 2, product: "Bolt" }] });
	expect(await items({ get }, FIRST)).toEqual(["Screw"]);
	expect(await items({ get }, deep.ID)).toEqual(["Nut", "Bolt"]);
	expect((await get("Orders?$filter=items/any(i:i/product eq 'Nail')&$expand=items")).body.value)
		.toMatchObject([{ number: 2000, items: [{ product: "Nail" }] }]);
	await online(true);
	expect(await vault.sync()).toMatchObject({ open: 0 });
	expect(await items(other, FIRST)).toEqual(["Screw"]);
	expect(await items(other, one.ID)).toEqual(["Nail"]);
	expect(await items(other, deep.ID)).toEqual(["Nut", "Bolt"]);
});

test("an order changed and given a new item: its other items stay", async ({ page }) => {
	const { vault, send, other, online } = await openOrders(page);
	await online(false);
	await send("PATCH", `Orders(${FOURTH})`, { title: "Changed" });
	await send("POST", `Orders(${FOURTH})/items`, { product: "Screw" });
	await online(true);
	expect(await vault.sync()).toEqual({ sent: 2, open: 0 });
	const { body } = await other.get(`Orders(${FOURTH})?$expand=items($orderby=position)`);
	expect([body.title, body.items.map((i) => i.product).sort()]).toEqual(["Changed", ["Part 0", "Part 3", "Part 4", "Screw"]]);
});

test("deleting an order offline takes its items along", async ({ page }) => {
	const { vault, send, get, online } = await openOrders(page);
	await vault.fetch("Items");
	await online(false);
	const before = Number((await get("Items/$count")).body);
	await send("DELETE", `Orders(${FOURTH})`);
	expect(Number((await get("Items/$count")).body)).toBe(before - 3);
});

test("a key the server gives replaces the made-up one, also where others refer to it", async ({ page }) => {
	const { vault, send, get, other, online } = await openOrders(page);
	await vault.fetch("Customers");
	await online(false);
	const { body: customer } = await send("POST", "Customers", { name: "New customer", city: "Bonn" });
	expect(customer.ID).toBeLessThan(0);
	const { body: order } = await send("POST", "Orders", { number: 2000, customer_ID: customer.ID });
	await send("PATCH", `Orders(${SECOND})`, { customer_ID: customer.ID });
	expect((await get(`Orders(${order.ID})?$expand=customer`)).body.customer.name).toBe("New customer");
	await online(true);
	expect(await vault.sync()).toEqual({ sent: 3, open: 0 });
	const { body } = await other.get(`Orders(${order.ID})?$expand=customer`);
	expect(body.customer).toEqual({ ID: 7, name: "New customer", city: "Bonn" });
	expect((await other.get(`Orders(${SECOND})`)).body.customer_ID).toBe(7);
	// a page that still shows the made-up key
	expect((await get(`Customers(${customer.ID})`)).body).toMatchObject({ ID: 7, name: "New customer" });
});

test("a page with late timers sends one new record after the other", async ({ page }) => {
	const { vault, send, online } = await openOrders(page);
	await online(false);
	for (const number of [2000, 2001, 2002]) await send("POST", "Orders", { number });
	await online(true);
	await page.evaluate(() => {
		const { setTimeout: soon } = window;
		window.setTimeout = (work, ms = 0, ...args) => soon(work, ms + 100, ...args);
	});
	expect(await vault.sync()).toEqual({ sent: 3, open: 0 });
});

test("a conflict waits for a decision, everything else is sent", async ({ page }) => {
	const { vault, send, other, online } = await openOrders(page);
	await online(false);
	for (const id of [FIRST, SECOND, FOURTH]) await send("PATCH", `Orders(${id})`, { title: "mine" });
	await send("POST", "Orders", { number: 2000 });
	await other.send("PATCH", `Orders(${FIRST})`, { title: "theirs", status: "X" });
	await other.send("PATCH", `Orders(${SECOND})`, { title: "theirs" });
	await online(true);
	expect(await vault.sync()).toEqual({ sent: 2, open: 2 });
	expect((await other.get(`Orders(${FOURTH})`)).body.title).toBe("mine");
	expect(await vault.state()).toMatchObject({ pending: 2, conflicts: 2, changes: [
		{ state: "conflict", deleted: false, fields: [{ name: "title", mine: "mine", server: "theirs" }] }, { state: "conflict" }
	] });
	expect(await vault.sync()).toEqual({ sent: 0, open: 2 }); // not overwritten by trying again
	const [first, second] = (await vault.state()).changes;
	await vault.resolve(first.id, "mine");
	await vault.resolve(second.id, "server");
	expect(await vault.state()).toMatchObject({ pending: 1, conflicts: 0 });
	expect(await vault.sync()).toEqual({ sent: 1, open: 0 });
	expect((await other.get(`Orders(${FIRST})`)).body).toMatchObject({ title: "mine", status: "X" });
	expect((await other.get(`Orders(${SECOND})`)).body.title).toBe("theirs");
});

test("a record that was deleted on the server: the change can only be dropped", async ({ page }) => {
	const { vault, send, get, other, online } = await openOrders(page);
	await online(false);
	await send("PATCH", `Orders(${FIRST})`, { title: "mine" });
	await other.send("DELETE", `Orders(${FIRST})`);
	await online(true);
	await vault.sync();
	const [change] = (await vault.state()).changes;
	expect(change).toMatchObject({ state: "conflict", deleted: true });
	expect((await get(`Orders(${FIRST})`)).body.title).toBe("mine");
	await expect(vault.resolve(change.id, "mine")).rejects.toThrow("deleted on the server");
	await vault.resolve(change.id, "server");
	expect((await vault.state()).pending).toBe(0);
	await online(false);
	expect((await get(`Orders(${FIRST})`)).status).toBe(404);
});

test("what the server refuses stays, with its reason, and can be corrected", async ({ page }) => {
	const { vault, send, other, online } = await openOrders(page);
	await online(false);
	await send("PATCH", `Orders(${FIRST})`, { status: "far too long" });
	await send("PATCH", `Orders(${SECOND})`, { title: "fine" });
	await online(true);
	expect(await vault.sync()).toEqual({ sent: 1, open: 1 });
	expect((await vault.state()).changes).toMatchObject([{ state: "rejected", message: expect.stringMatching(/\S/) }]);
	await send("PATCH", `Orders(${FIRST})`, { status: "A" });
	expect(await vault.state()).toMatchObject({ pending: 1, conflicts: 0 });
	expect(await vault.sync()).toEqual({ sent: 1, open: 0 });
	expect((await other.get(`Orders(${FIRST})`)).body.status).toBe("A");
});

/** The connection breaks once: after the server has the change, or before */
function breakOnce(network, when) {
	let left = 1;
	return network(async ({ method }, pass) => {
		const breaks = method === "POST" && left-- > 0;
		if (!breaks) return pass();
		if (when === "after") await pass();
		return null;
	});
}

for (const when of ["before", "after"]) {
	test(`the connection breaks ${when} the server has a change: it is there once in the end`, async ({ page }) => {
		const { vault, network, send, other, online } = await openOrders(page);
		await online(false);
		await send("POST", "Orders", { number: 2000, title: "once", items: [{ position: 1, product: "Nut" }] });
		await send("PATCH", `Orders(${FIRST})`, { title: "mine" });
		await online(true);
		await breakOnce(network, when);
		await expect(vault.sync()).rejects.toThrow("cannot be reached");
		expect((await vault.state()).pending).toBe(3); // the item counts too
		expect(await vault.sync()).toEqual({ sent: 3, open: 0 });
		expect((await other.get("Orders?$filter=number eq 2000&$expand=items")).body.value).toMatchObject([
			{ title: "once", items: [{ product: "Nut" }] }
		]);
		expect((await other.get(`Orders(${FIRST})`)).body.title).toBe("mine");
	});
}

test("a lost answer nobody can check: unclear, never sent again unasked", async ({ page }) => {
	const { vault, network, send, get, other, online } = await openVault(page);
	await vault.fetch("Customers");
	await online(false);
	const { body: customer } = await send("POST", "Customers", { name: "New customer" });
	await online(true);
	await breakOnce(network, "after");
	await expect(vault.sync()).rejects.toThrow("cannot be reached");
	expect((await send("PATCH", `Customers(${customer.ID})`, { name: "x" })).status).toBe(409);
	await vault.sync();
	await vault.sync();
	expect((await vault.state()).changes).toMatchObject([{ state: "unclear", title: "New customer" }]);
	expect((await other.get("Customers/$count")).body).toBe("7");
	await vault.resolve((await vault.state()).changes[0].id, "server");
	expect((await get("Customers/$count")).body).toBe("7");
});

test("a change set is done as a whole, here and on the server", async ({ page }) => {
	const { vault, sendText, other, online } = await openOrders(page);
	const batch = async (...requests) => {
		const parts = requests.map(([method, url, body], i) => ["Content-Type: application/http",
			"Content-Transfer-Encoding: binary", `Content-ID: ${i}.0`, "", `${method} ${url} HTTP/1.1`,
			"Content-Type: application/json", "", JSON.stringify(body)].join("\r\n"));
		const set = `Content-Type: multipart/mixed;boundary=set\r\n\r\n${multipart("set", parts)}`;
		return (await sendText("$batch", multipart("all", [set]), "multipart/mixed;boundary=all")).body;
	};
	await online(false);
	expect(await batch(["PATCH", `Orders(${FIRST})`, { title: "a" }], ["PATCH", `Orders(${guid(9, 9)})`, { title: "b" }]))
		.toContain("404 Not Found");
	expect((await vault.state()).pending).toBe(0);
	const done = await batch(["PATCH", `Orders(${FIRST})`, { title: "a" }], ["PATCH", `Orders(${SECOND})`, { title: "b" }]);
	expect(done.match(/HTTP\/1\.1 200 OK/g)).toHaveLength(2);
	expect(done).toContain("Content-ID: 1.0");
	await other.send("PATCH", `Orders(${SECOND})`, { title: "theirs" });
	await online(true);
	expect(await vault.sync()).toEqual({ sent: 0, open: 2 });
	expect((await vault.state()).changes.map((c) => c.state)).toEqual(["pending", "conflict"]);
	expect((await other.get(`Orders(${FIRST})`)).body.title).toBe("Desk");
	await vault.resolve((await vault.state()).changes[1].id, "mine");
	expect(await vault.sync()).toEqual({ sent: 2, open: 0 });
});

test("online, changes go straight to the server, and the stored rows follow", async ({ page }) => {
	const { vault, online, send, get } = await openOrders(page);
	const { body } = await get(`Orders(${FIRST})`);
	const direct = await send("PATCH", `Orders(${FIRST})`, { title: "direct" }, { "If-Match": body["@odata.etag"] });
	expect(direct.status).toBe(200);
	expect((await vault.state()).pending).toBe(0);
	await vault.update(); // comes after the reload the change started
	await online(false);
	expect((await get(`Orders(${FIRST})`)).body.title).toBe("direct");
});

test("local: changes are kept on the device until the sync, also online", async ({ page }) => {
	const { vault, send, other } = await openOrders(page, { mode: "local" });
	await send("PATCH", `Orders(${FIRST})`, { title: "later" });
	expect((await other.get(`Orders(${FIRST})`)).body.title).toBe("Desk");
	expect(await vault.sync()).toEqual({ sent: 1, open: 0 });
	expect((await other.get(`Orders(${FIRST})`)).body.title).toBe("later");
});

test("unsent changes survive a restart and an update; reset refuses to lose them", async ({ page }) => {
	const first = await openOrders(page);
	await first.online(false);
	await first.send("PATCH", `Orders(${FIRST})`, { title: "kept" });
	const { vault, get, other } = await openVault(page);
	expect((await vault.state()).pending).toBe(1);
	await vault.update();
	expect((await get(`Orders(${FIRST})`)).body.title).toBe("kept");
	await expect(vault.reset()).rejects.toThrow("1 changes are not sent yet");
	await vault.sync();
	expect((await other.get(`Orders(${FIRST})`)).body.title).toBe("kept");
	await vault.reset();
	expect((await stored(page)).filter((k) => !k.startsWith("metadata|"))).toEqual([]);
});

test("two services: one sync sends the changes of both, one that fails does not stop the other", async ({ page }) => {
	const { vault, network, send, get, other, online } = await openOrders(page, { services: [STOCK, ORDERS] });
	await vault.fetch("Stock");
	await expect(vault.fetch("Notes")).rejects.toThrow("several services have Notes");
	await vault.fetch("Notes", { service: STOCK });
	await online(false);
	expect((await get(`${STOCK}Notes`)).body.value).toHaveLength(1);
	expect((await get("Notes")).status).toBe(504);
	await send("PATCH", `${STOCK}Stock('Part 1')`, { amount: 5 });
	await send("PATCH", `Orders(${FIRST})`, { title: "both" });
	expect((await vault.state()).changes.map((c) => new URL(c.service).pathname)).toEqual([STOCK, ORDERS]);
	await online(true);
	const open = await network(({ method, url }, pass) => (url.includes(STOCK) && method === "POST"
		? { status: 503, json: { error: { message: "Closed" } } } : pass()));
	await expect(vault.sync()).rejects.toThrow("Closed");
	expect((await other.get(`Orders(${FIRST})`)).body.title).toBe("both");
	expect((await vault.state()).pending).toBe(1);
	await open();
	expect(await vault.sync()).toEqual({ sent: 1, open: 0 });
	expect((await other.get(`${STOCK}Stock('Part 1')`)).body.amount).toBe(5);
});

test("what cannot be done offline says so and changes nothing", async ({ page }) => {
	const { vault, send, online } = await openOrders(page);
	await online(false);
	const tries = [
		[501, "POST", "submit", {}], [501, "PUT", `Orders(${FIRST})`, { title: "x" }],
		[400, "POST", "Orders", { nothing: 1 }], [404, "PATCH", `Orders(${guid(9, 9)})`, { title: "x" }],
		[409, "POST", "Orders", { ID: FIRST }], [501, "POST", "Orders", { "customer@odata.bind": "Customers(1)" }],
		[501, "POST", "Orders", { customer: { ID: 1 } }], [501, "PATCH", `Orders(${FIRST})`, { items: [] }],
		[404, "PATCH", `Orders(${FIRST})/customer`, { name: "x" }]
	];
	for (const [status, ...request] of tries) {
		expect((await send(...request)).status, request.join(" ")).toBe(status);
	}
	expect((await vault.state()).pending).toBe(0);
});
