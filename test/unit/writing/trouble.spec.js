// What can go wrong between the device and the server while changes are sent.
import { expect, test } from "../../counting/page.js";
import { cutServer, goOnline } from "../network.js";
import { STOCK, guid, multipart, openVault } from "../vault.js";

const FIRST = guid(1, 1); // order 1000

test.beforeEach(async ({ request }) => {
	expect((await request.post("/test/reset")).status()).toBe(204);
});

/** A vault with all orders */
async function openOrders(page) {
	const all = await openVault(page);
	await all.vault.fetch("Orders", { expand: "items,customer" });
	return all;
}

test("changed here, deleted there, then deleted here too: that is no conflict", async ({ page }) => {
	const { vault, send, other, online } = await openOrders(page);
	await online(false);
	await send("PATCH", `Orders(${FIRST})`, { title: "mine" });
	await other.send("DELETE", `Orders(${FIRST})`);
	await online(true);
	await vault.sync();
	expect((await vault.state()).conflicts).toBe(1);
	expect((await send("DELETE", `Orders(${FIRST})`)).status).toBe(204);
	await vault.sync();
	expect((await vault.state()).pending).toBe(0);
});

test("the server gives a name as key: its picture, and a page that still uses the old one, find the record", async ({ page }) => {
	const { vault, send, get, upload, other, online } = await openVault(page, { service: STOCK });
	await vault.fetch("Stock", { media: ["image"] });
	await online(false);
	const { body: { product } } = await send("POST", "Stock", { warehouse: "C", amount: 7 });
	const path = `Stock('${encodeURIComponent(product)}')`, onServer = "Stock('Part%20''new''')/image";
	expect(await upload(`${path}/image`, [1, 2, 3], "image/svg+xml")).toBe(204);
	await online(true);
	expect(await vault.sync()).toEqual({ sent: 2, open: 0 });
	expect((await other.file(onServer)).bytes).toBe("010203");
	expect((await get(path)).body).toMatchObject({ product: "Part 'new'", amount: 7 });
	expect(await upload(`${path}/image`, [4], "image/svg+xml")).toBe(204);
	await vault.sync();
	expect((await other.file(onServer)).bytes).toBe("04");
});

test("an order of a new customer who is dropped: it cannot be sent", async ({ page }) => {
	const { vault, send, online } = await openOrders(page);
	await vault.fetch("Customers");
	await online(false);
	const { body: customer } = await send("POST", "Customers", { name: "New customer" });
	await send("PATCH", `Orders(${FIRST})`, { customer_ID: customer.ID });
	await vault.resolve((await vault.state()).changes[0].id, "server");
	await online(true);
	expect(await vault.sync()).toMatchObject({ sent: 0 });
	const [change] = (await vault.state()).changes;
	expect(change).toMatchObject({ state: "rejected", message: expect.stringContaining("new record") });
	await vault.resolve(change.id, "mine");
	expect((await vault.state()).changes).toMatchObject([{ state: "pending" }]);
});

for (const when of ["before", "after"]) {
	test(`the connection breaks ${when} the server deletes: deleted once, no conflict`, async ({ page }) => {
		const { vault, network, send, other, online } = await openOrders(page);
		await online(false);
		await send("DELETE", `Orders(${FIRST})`);
		await online(true);
		const mend = await network(async ({ method }, pass) => {
			if (method !== "POST") return pass();
			if (when === "after") await pass();
			return null;
		});
		await expect(vault.sync()).rejects.toThrow("cannot be reached");
		await mend();
		await vault.sync();
		expect((await vault.state()).pending).toBe(0);
		expect((await other.get(`Orders(${FIRST})`)).status).toBe(404);
	});
}

test("another selection while a change waits: it is sent, also of a row that is not here any more", async ({ page }) => {
	const { vault, send, other, online } = await openVault(page, { service: "/odata/v2/orders/" });
	const path = `Orders(guid'${FIRST}')`;
	await vault.fetch("Orders");
	await online(false);
	await send("MERGE", path, { title: "changed" });
	await online(true);
	await vault.fetch("Orders", { filter: "number gt 1040" });
	expect(await vault.sync()).toEqual({ sent: 1, open: 0 });
	expect((await other.get(path)).body.d.title).toBe("changed");
});

test("the server goes away without a word: a change is kept", async ({ page }) => {
	const { vault, send, other } = await openOrders(page);
	await cutServer(page);
	expect((await send("PATCH", `Orders(${FIRST})`, { title: "kept" })).status).toBe(200);
	expect(await vault.state()).toMatchObject({ online: false, pending: 1 });
	await goOnline(page);
	await vault.sync();
	expect((await other.get(`Orders(${FIRST})`)).body.title).toBe("kept");
});

test("changed on the server, but reading it again fails: the stored rows stay as they were", async ({ page }) => {
	const { vault, network, send, get, online } = await openOrders(page);
	await network(({ method }, pass) => (method === "GET" ? { status: 500, body: "Out of order" } : pass()));
	expect((await send("PATCH", `Orders(${FIRST})`, { title: "direct" }, { "If-Match": "*" })).status).toBe(200);
	await expect(vault.update()).rejects.toThrow("HTTP 500");
	await online(false);
	expect((await get(`Orders(${FIRST})`)).body.title).toBe("Desk");
});

test("a $batch that needs the server while a change waits goes there as a whole", async ({ page }) => {
	const { vault, send, sendText, online } = await openOrders(page);
	await online(false);
	await send("PATCH", `Orders(${FIRST})`, { title: "waits" });
	await online(true);
	const part = (line, body = "") => ["Content-Type: application/http", "", `${line} HTTP/1.1`, "Content-Type: application/json", "", body].join("\r\n");
	const { status, body } = await sendText("$batch", multipart("b", [
		part("POST Customers", "{\"name\":\"Direct\"}"), part("GET Customers?$filter=name%20eq%20'Direct'")]), "multipart/mixed;boundary=b");
	expect(status).toBe(200);
	expect(body).toContain("\"Direct\"");
	expect((await vault.state()).pending).toBe(1); // nothing of it was kept here
});

/** One offline change of the first order, and the network back */
async function changeOffline(page) {
	const all = await openOrders(page);
	await all.online(false);
	await all.send("PATCH", `Orders(${FIRST})`, { title: "mine" });
	await all.online(true);
	return all;
}

test("the service is closed for a moment: that is no refusal", async ({ page }) => {
	const { vault, network } = await changeOffline(page);
	const refusal = ["Content-Type: application/http", "Content-Transfer-Encoding: binary", "", "HTTP/1.1 503 Service Unavailable",
		"Content-Type: application/json", "", JSON.stringify({ error: { code: "x", message: "Closed" } }), ""].join("\r\n");
	const open = await network(({ method }, pass) => (method === "POST" ? { status: 200, body: multipart("b", [refusal]),
		headers: { "OData-Version": "4.0", "Content-Type": "multipart/mixed;boundary=b" } } : pass()));
	await expect(vault.sync()).rejects.toThrow("Closed");
	expect((await vault.state()).changes).toMatchObject([{ state: "pending" }]);
	await open();
	expect(await vault.sync()).toEqual({ sent: 1, open: 0 });
});

test("the service takes a change and warns about it: that is no refusal", async ({ page }) => {
	const { vault, network, other } = await changeOffline(page);
	const messages = JSON.stringify([{ code: "x", message: "Delivery will take longer", numericSeverity: 3 }]);
	let isWarned = false;
	await network(async ({ method }, pass) => {
		const { response } = await pass();
		if (method !== "POST") return { response };
		const text = await response.text(), body = text.replace(/HTTP\/1\.1 20\d [^\r]*\r\n/, `$&sap-messages: ${messages}\r\n`);
		isWarned = body !== text;
		const headers = { ...response.headers() };
		delete headers["content-length"];
		return { status: response.status(), headers, body };
	});
	expect(await vault.sync()).toEqual({ sent: 1, open: 0 });
	expect(isWarned).toBe(true);
	expect((await other.get(`Orders(${FIRST})`)).body.title).toBe("mine");
});

test("the server's row cannot be read after a conflict: the change is kept until it can", async ({ page }) => {
	const { vault, network, other } = await changeOffline(page);
	await other.send("PATCH", `Orders(${FIRST})`, { title: "theirs" });
	const mend = await network(({ method, url }, pass) => (method === "GET" && url.includes(FIRST) ? { status: 500, body: "" } : pass()));
	await expect(vault.sync()).rejects.toThrow("HTTP 500");
	expect((await vault.state()).pending).toBe(1);
	await mend();
	expect(await vault.sync()).toEqual({ sent: 0, open: 1 });
	expect((await vault.state()).conflicts).toBe(1);
});
