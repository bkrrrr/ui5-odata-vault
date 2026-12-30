// Changes made offline, and what becomes of them when they are sent to a real service.
import { expect, test } from "@playwright/test";
import { memoryStore } from "../../../src/vault/index.js";
import { slowTimers } from "../ui5.js";
import { ROOT, openVault } from "../vault.js";

const guid = (kind, n) => `${String(kind).padStart(8, "0")}-0000-4000-8000-${String(n).padStart(12, "0")}`;
const FIRST = guid(1, 1), SECOND = guid(1, 2), FOURTH = guid(1, 4); // orders 1000 (no items), 1001 (one), 1003 (three)

test.beforeEach(async ({ request }) => {
	expect((await request.post("/test/reset")).status()).toBe(204);
});

/** A vault with all orders, and someone else who works on the server directly */
async function open(baseURL, options) {
	const all = await openVault({ baseURL, ...options });
	const { scope } = all;
	const other = async (method, path, body) => {
		const url = `${baseURL}${path.startsWith("/") ? "" : ROOT}${path}`;
		const current = method === "GET" ? null : await fetch(url).then((r) => r.headers.get("etag"));
		const response = await fetch(url, { method, body: body && JSON.stringify(body),
			headers: { "Content-Type": "application/json", ...current ? { "If-Match": current } : {} } });
		const text = await response.text();
		return { status: response.status, body: text && JSON.parse(text) };
	};
	const online = (onLine) => () => { scope.navigator.onLine = onLine; };
	return { ...all, other, offline: online(false), online: online(true) };
}
const openOrders = async (baseURL, options) => {
	const all = await open(baseURL, options);
	await all.vault.fetch("Orders", { expand: "items,customer" });
	return all;
};

test("create, change and delete offline: seen at once, on the server after the sync", async ({ baseURL }) => {
	const { vault, send, get, other, offline, online } = await openOrders(baseURL);
	offline();
	const created = await send("POST", "Orders", { number: 2000, title: "Made offline" });
	expect(created).toMatchObject({ status: 201, body: { number: 2000, title: "Made offline", status: null } });
	expect((await send("PATCH", `Orders(${FIRST})`, { title: "Changed offline" })).body.title).toBe("Changed offline");
	expect((await send("DELETE", `Orders(${FOURTH})`)).status).toBe(204);
	expect((await get("Orders/$count")).body).toBe("47");
	expect((await get(`Orders(${FOURTH})`)).status).toBe(404);
	expect((await get("Orders?$filter=contains(title,'offline')&$select=number&$orderby=number")).body.value.map((o) => o.number))
		.toEqual([1000, 2000]);
	expect(vault.state).toMatchObject({ pending: 3, conflicts: 0, changes: [
		{ set: "Orders", kind: "create", title: "Made offline", state: "pending" },
		{ kind: "update", fields: [{ name: "title", label: "Title", mine: "Changed offline", server: "Desk" }] },
		{ kind: "delete" }
	] });

	online();
	expect(await vault.sync()).toEqual({ sent: 3, open: 0 });
	expect((await other("GET", `Orders(${created.body.ID})`)).body.title).toBe("Made offline");
	expect((await other("GET", `Orders(${FIRST})`)).body.title).toBe("Changed offline");
	expect((await other("GET", `Orders(${FOURTH})`)).status).toBe(404);
	expect(vault.state).toMatchObject({ pending: 0, sets: [{ set: "Orders", rows: 47 }, { with: "Orders" }, { with: "Orders" }] });
	offline();
	expect((await get(`Orders(${FIRST})`)).body.title).toBe("Changed offline");
});

test("changes of the same record become one; a new record that is deleted again leaves nothing", async ({ baseURL }) => {
	const { vault, send, other, offline, online } = await openOrders(baseURL);
	offline();
	const { body: created } = await send("POST", "Orders", { number: 2000 });
	await send("PATCH", `Orders(${created.ID})`, { title: "First" });
	await send("PATCH", `Orders(${created.ID})`, { title: "Second" });
	expect(vault.state.changes).toMatchObject([{ kind: "create", title: "Second" }]);
	const { body: gone } = await send("POST", "Orders", { number: 2001 });
	await send("POST", `Orders(${gone.ID})/items`, { product: "Screw" });
	await send("DELETE", `Orders(${gone.ID})`);
	await send("PATCH", `Orders(${FIRST})`, { title: "x" });
	await send("DELETE", `Orders(${FIRST})`);
	expect(vault.state.changes.map((c) => c.kind)).toEqual(["create", "delete"]);
	online();
	await vault.sync();
	expect((await other("GET", `Orders(${created.ID})`)).body.title).toBe("Second");
	expect((await other("GET", `Orders(${gone.ID})`)).status).toBe(404);
	expect((await other("GET", "Orders/$count")).body).toBe(47);
});

test("items: made in a stored order, in a new one, and all at once", async ({ baseURL }) => {
	const { vault, send, get, other, offline, online } = await openOrders(baseURL);
	offline();
	const items = async (from, id) => (await from("GET", `Orders(${id})/items?$orderby=position`)).body.value.map((i) => i.product);
	await send("POST", `Orders(${FIRST})/items`, { position: 1, product: "Screw" });
	const { body: one } = await send("POST", "Orders", { number: 2000 });
	await send("POST", `Orders(${one.ID})/items`, { position: 1, product: "Nail" });
	const { body: deep } = await send("POST", "Orders", { number: 2001,
		items: [{ position: 1, product: "Nut" }, { position: 2, product: "Bolt" }] });
	expect(await items(send, FIRST)).toEqual(["Screw"]);
	expect(await items(send, deep.ID)).toEqual(["Nut", "Bolt"]);
	expect((await get("Orders?$filter=items/any(i:i/product eq 'Nail')&$expand=items")).body.value)
		.toMatchObject([{ number: 2000, items: [{ product: "Nail" }] }]);
	online();
	expect(await vault.sync()).toMatchObject({ open: 0 });
	expect(await items(other, FIRST)).toEqual(["Screw"]);
	expect(await items(other, one.ID)).toEqual(["Nail"]);
	expect(await items(other, deep.ID)).toEqual(["Nut", "Bolt"]);
});

test("an order changed and given a new item: its other items stay", async ({ baseURL }) => {
	const { vault, send, other, offline, online } = await openOrders(baseURL);
	offline();
	await send("PATCH", `Orders(${FOURTH})`, { title: "Changed" });
	await send("POST", `Orders(${FOURTH})/items`, { product: "Screw" });
	online();
	expect(await vault.sync()).toEqual({ sent: 2, open: 0 });
	const { body } = await other("GET", `Orders(${FOURTH})?$expand=items($orderby=position)`);
	expect([body.title, body.items.map((i) => i.product).sort()]).toEqual(["Changed", ["Part 0", "Part 3", "Part 4", "Screw"]]);
});

test("deleting an order offline takes its items along", async ({ baseURL }) => {
	const { vault, send, get, offline } = await openOrders(baseURL);
	await vault.fetch("Items");
	offline();
	const before = Number((await get("Items/$count")).body);
	await send("DELETE", `Orders(${FOURTH})`);
	expect(Number((await get("Items/$count")).body)).toBe(before - 3);
});

test("a key the server gives replaces the made-up one, also where others refer to it", async ({ baseURL }) => {
	const { vault, send, get, other, offline, online } = await openOrders(baseURL);
	await vault.fetch("Customers");
	offline();
	const { body: customer } = await send("POST", "Customers", { name: "New customer", city: "Bonn" });
	expect(customer.ID).toBeLessThan(0);
	const { body: order } = await send("POST", "Orders", { number: 2000, customer_ID: customer.ID });
	await send("PATCH", `Orders(${SECOND})`, { customer_ID: customer.ID });
	expect((await get(`Orders(${order.ID})?$expand=customer`)).body.customer.name).toBe("New customer");
	online();
	expect(await vault.sync()).toEqual({ sent: 3, open: 0 });
	const { body } = await other("GET", `Orders(${order.ID})?$expand=customer`);
	expect(body.customer).toEqual({ ID: 7, name: "New customer", city: "Bonn" });
	expect((await other("GET", `Orders(${SECOND})`)).body.customer_ID).toBe(7);
	// a page that still shows the made-up key
	expect((await get(`Customers(${customer.ID})`)).body).toMatchObject({ ID: 7, name: "New customer" });
});

test("a page with late timers sends one new record after the other", async ({ baseURL }) => {
	const { vault, send, offline, online } = await openOrders(baseURL);
	offline();
	for (const number of [2000, 2001, 2002]) await send("POST", "Orders", { number });
	online();
	slowTimers(100);
	try {
		expect(await vault.sync()).toEqual({ sent: 3, open: 0 });
	} finally {
		slowTimers(0);
	}
});

test("a conflict waits for a decision, everything else is sent", async ({ baseURL }) => {
	const { vault, send, other, offline, online } = await openOrders(baseURL);
	offline();
	for (const id of [FIRST, SECOND, FOURTH]) await send("PATCH", `Orders(${id})`, { title: "mine" });
	await send("POST", "Orders", { number: 2000 });
	await other("PATCH", `Orders(${FIRST})`, { title: "theirs", status: "X" });
	await other("PATCH", `Orders(${SECOND})`, { title: "theirs" });
	online();
	expect(await vault.sync()).toEqual({ sent: 2, open: 2 });
	expect((await other("GET", `Orders(${FOURTH})`)).body.title).toBe("mine");
	expect(vault.state).toMatchObject({ pending: 2, conflicts: 2, changes: [
		{ state: "conflict", deleted: false, fields: [{ name: "title", mine: "mine", server: "theirs" }] }, { state: "conflict" }
	] });
	expect(await vault.sync()).toEqual({ sent: 0, open: 2 }); // not overwritten by trying again
	const [first, second] = vault.state.changes;
	await vault.resolve(first.id, "mine");
	await vault.resolve(second.id, "server");
	expect(vault.state).toMatchObject({ pending: 1, conflicts: 0 });
	expect(await vault.sync()).toEqual({ sent: 1, open: 0 });
	expect((await other("GET", `Orders(${FIRST})`)).body).toMatchObject({ title: "mine", status: "X" });
	expect((await other("GET", `Orders(${SECOND})`)).body.title).toBe("theirs");
});

test("a record that was deleted on the server: the change can only be dropped", async ({ baseURL }) => {
	const { vault, send, get, other, offline, online } = await openOrders(baseURL);
	offline();
	await send("PATCH", `Orders(${FIRST})`, { title: "mine" });
	await other("DELETE", `Orders(${FIRST})`);
	online();
	await vault.sync();
	const [change] = vault.state.changes;
	expect(change).toMatchObject({ state: "conflict", deleted: true });
	expect((await get(`Orders(${FIRST})`)).body.title).toBe("mine");
	await expect(vault.resolve(change.id, "mine")).rejects.toThrow("deleted on the server");
	await vault.resolve(change.id, "server");
	expect(vault.state.pending).toBe(0);
	offline();
	expect((await get(`Orders(${FIRST})`)).status).toBe(404);
});

test("what the server refuses stays, with its reason, and can be corrected", async ({ baseURL }) => {
	const { vault, send, other, offline, online } = await openOrders(baseURL);
	offline();
	await send("PATCH", `Orders(${FIRST})`, { status: "far too long" });
	await send("PATCH", `Orders(${SECOND})`, { title: "fine" });
	online();
	expect(await vault.sync()).toEqual({ sent: 1, open: 1 });
	expect(vault.state.changes).toMatchObject([{ state: "rejected", message: expect.stringMatching(/\S/) }]);
	await send("PATCH", `Orders(${FIRST})`, { status: "A" });
	expect(vault.state).toMatchObject({ pending: 1, conflicts: 0 });
	expect(await vault.sync()).toEqual({ sent: 1, open: 0 });
	expect((await other("GET", `Orders(${FIRST})`)).body.status).toBe("A");
});

/** A network that breaks once: after the server has the request, or before */
function breakOnce(scope, when) {
	let left = 1;
	scope.network = async (input, init) => {
		const isChange = init?.method === "POST";
		if (isChange && when === "before" && left-- > 0) throw new TypeError("broken");
		const response = await fetch(input, init);
		if (isChange && when === "after" && left-- > 0) throw new TypeError("broken");
		return response;
	};
}

for (const when of ["before", "after"]) {
	test(`the connection breaks ${when} the server has a change: it is there once in the end`, async ({ baseURL }) => {
		const { vault, scope, send, other, offline, online } = await openOrders(baseURL);
		offline();
		await send("POST", "Orders", { number: 2000, title: "once", items: [{ position: 1, product: "Nut" }] });
		await send("PATCH", `Orders(${FIRST})`, { title: "mine" });
		online();
		breakOnce(scope, when);
		await expect(vault.sync()).rejects.toThrow("cannot be reached");
		expect(vault.state.pending).toBe(3); // the item counts too
		expect(await vault.sync()).toEqual({ sent: 3, open: 0 });
		expect((await other("GET", "Orders?$filter=number eq 2000&$expand=items")).body.value).toMatchObject([
			{ title: "once", items: [{ product: "Nut" }] }
		]);
		expect((await other("GET", `Orders(${FIRST})`)).body.title).toBe("mine");
	});
}

test("a lost answer nobody can check: unclear, never sent again unasked", async ({ baseURL }) => {
	const { vault, scope, send, get, other, offline, online } = await open(baseURL);
	await vault.fetch("Customers");
	offline();
	const { body: customer } = await send("POST", "Customers", { name: "New customer" });
	online();
	breakOnce(scope, "after");
	await expect(vault.sync()).rejects.toThrow("cannot be reached");
	expect((await send("PATCH", `Customers(${customer.ID})`, { name: "x" })).status).toBe(409);
	await vault.sync();
	await vault.sync();
	expect(vault.state.changes).toMatchObject([{ state: "unclear", title: "New customer" }]);
	expect((await other("GET", "Customers/$count")).body).toBe(7);
	await vault.resolve(vault.state.changes[0].id, "server");
	expect((await get("Customers/$count")).body).toBe("7");
});

test("a change set is done as a whole, here and on the server", async ({ baseURL }) => {
	const { vault, scope, other, offline, online } = await openOrders(baseURL);
	const batch = async (...requests) => {
		const parts = requests.map(([method, url, body], i) => ["--set", "Content-Type: application/http",
			"Content-Transfer-Encoding: binary", `Content-ID: ${i}.0`, "", `${method} ${url} HTTP/1.1`,
			"Content-Type: application/json", "", JSON.stringify(body)].join("\r\n"));
		const response = await scope.fetch(`${baseURL}${ROOT}$batch`, { method: "POST",
			headers: { "Content-Type": "multipart/mixed;boundary=all" },
			body: ["--all", "Content-Type: multipart/mixed;boundary=set", "", ...parts, "--set--", "--all--", ""].join("\r\n") });
		return response.text();
	};
	offline();
	expect(await batch(["PATCH", `Orders(${FIRST})`, { title: "a" }], ["PATCH", `Orders(${guid(9, 9)})`, { title: "b" }]))
		.toContain("404 Not Found");
	expect(vault.state.pending).toBe(0);
	const done = await batch(["PATCH", `Orders(${FIRST})`, { title: "a" }], ["PATCH", `Orders(${SECOND})`, { title: "b" }]);
	expect(done.match(/HTTP\/1\.1 200 OK/g)).toHaveLength(2);
	expect(done).toContain("Content-ID: 1.0");
	await other("PATCH", `Orders(${SECOND})`, { title: "theirs" });
	online();
	expect(await vault.sync()).toEqual({ sent: 0, open: 2 });
	expect(vault.state.changes.map((c) => c.state)).toEqual(["pending", "conflict"]);
	expect((await other("GET", `Orders(${FIRST})`)).body.title).toBe("Desk");
	await vault.resolve(vault.state.changes[1].id, "mine");
	expect(await vault.sync()).toEqual({ sent: 2, open: 0 });
});

test("online, changes go straight to the server, and the stored rows follow", async ({ baseURL }) => {
	const { vault, scope, send, get } = await openOrders(baseURL);
	const { body } = await get(`Orders(${FIRST})`);
	const direct = await send("PATCH", `Orders(${FIRST})`, { title: "direct" }, { "If-Match": body["@odata.etag"] });
	expect(direct.status).toBe(200);
	expect(vault.state.pending).toBe(0);
	await vault.update(); // comes after the reload the change started
	scope.navigator.onLine = false;
	expect((await get(`Orders(${FIRST})`)).body.title).toBe("direct");
});

test("local: changes are kept on the device until the sync, also online", async ({ baseURL }) => {
	const { vault, send, other } = await openOrders(baseURL, { mode: "local" });
	await send("PATCH", `Orders(${FIRST})`, { title: "later" });
	expect((await other("GET", `Orders(${FIRST})`)).body.title).toBe("Desk");
	expect(await vault.sync()).toEqual({ sent: 1, open: 0 });
	expect((await other("GET", `Orders(${FIRST})`)).body.title).toBe("later");
});

test("unsent changes survive a restart and an update; reset refuses to lose them", async ({ baseURL }) => {
	const entries = new Map();
	const first = await openOrders(baseURL, { store: memoryStore(entries) });
	first.offline();
	await first.send("PATCH", `Orders(${FIRST})`, { title: "kept" });
	await first.vault.stop();
	const { vault, get, other } = await open(baseURL, { store: memoryStore(entries) });
	expect(vault.state.pending).toBe(1);
	await vault.update();
	expect((await get(`Orders(${FIRST})`)).body.title).toBe("kept");
	await expect(vault.reset()).rejects.toThrow("1 changes are not sent yet");
	await vault.sync();
	expect((await other("GET", `Orders(${FIRST})`)).body.title).toBe("kept");
	await vault.reset();
	expect([...entries.keys()].filter((k) => !k.startsWith("metadata|"))).toEqual([]);
});

test("two services: one sync sends the changes of both, one that fails does not stop the other", async ({ baseURL }) => {
	const STOCK = "/odata/v4/stock/";
	const { vault, scope, send, get, other, offline, online } = await openOrders(baseURL, { services: [STOCK, ROOT] });
	await vault.fetch("Stock");
	await expect(vault.fetch("Notes")).rejects.toThrow("several services have Notes");
	await vault.fetch("Notes", { service: STOCK });
	offline();
	expect((await get(`${STOCK}Notes`)).body.value).toHaveLength(1);
	expect((await get("Notes")).status).toBe(504);
	await send("PATCH", `${STOCK}Stock('Part 1')`, { amount: 5 });
	await send("PATCH", `Orders(${FIRST})`, { title: "both" });
	expect(vault.state.changes.map((c) => new URL(c.service).pathname)).toEqual([STOCK, ROOT]);
	online();
	scope.network = async (input, init) => (String(input).includes(STOCK) && init?.method === "POST"
		? Response.json({ error: { message: "Closed" } }, { status: 503 }) : fetch(input, init));
	await expect(vault.sync()).rejects.toThrow("Closed");
	expect((await other("GET", `Orders(${FIRST})`)).body.title).toBe("both");
	expect(vault.state.pending).toBe(1);
	scope.network = fetch;
	expect(await vault.sync()).toEqual({ sent: 1, open: 0 });
	expect((await other("GET", `${STOCK}Stock('Part 1')`)).body.amount).toBe(5);
});

test("what cannot be done offline says so and changes nothing", async ({ baseURL }) => {
	const { vault, send, offline } = await openOrders(baseURL);
	offline();
	const tries = [
		[501, "POST", "submit", {}], [501, "PUT", `Orders(${FIRST})`, { title: "x" }],
		[400, "POST", "Orders", { nothing: 1 }], [404, "PATCH", `Orders(${guid(9, 9)})`, { title: "x" }],
		[409, "POST", "Orders", { ID: FIRST }], [501, "POST", "Orders", { "customer@odata.bind": "Customers(1)" }]
	];
	for (const [status, ...request] of tries) {
		expect((await send(...request)).status, request.join(" ")).toBe(status);
	}
	expect(vault.state.pending).toBe(0);
});
