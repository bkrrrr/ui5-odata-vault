// Edit, change, save and discard without the server: the draft is on the device, and what was saved is sent later.
import { expect, test } from "@playwright/test";
import { memoryStore } from "../../../src/vault/index.js";
import { openVault } from "../vault.js";

const DRAFTS = "/odata/v4/drafts/";
const guid = (kind, n) => `${String(kind).padStart(8, "0")}-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ID = guid(1, 4); // order 1003: three items, customer 4
const [FIRST, SECOND, THIRD] = [30, 31, 32].map((n) => guid(2, n));
const order = (active, id = ID) => `Orders(ID=${id},IsActiveEntity=${active})`;
const item = (id, active = false) => `Items(ID=${id},IsActiveEntity=${active})`;
const SAVED = order(true), DRAFT = order(false);
const ANY = { "If-Match": "*" };
const TIMES = ["createdAt", "modifiedAt", "modifiedBy", "@odata.etag", "@odata.context", "DraftMessages"];

test.beforeEach(async ({ request }) => {
	expect((await request.post("/test/reset")).status()).toBe(204);
});

async function open(baseURL, options) {
	const all = await openVault({ baseURL, services: [DRAFTS], ...options });
	const send = (method, path, body, headers) => all.send(method, `${DRAFTS}${path}`, body, headers);
	/** Someone else, always with the server */
	const other = async (method, path, body) => {
		const response = await fetch(new URL(`${DRAFTS}${path}`, baseURL), { method, body: body && JSON.stringify(body),
			headers: { "Content-Type": "application/json", ...method === "GET" ? {} : ANY } });
		const text = await response.text();
		return { status: response.status, body: text && JSON.parse(text) };
	};
	return { ...all, send, other, get: (path) => send("GET", path), online: (there) => { all.scope.navigator.onLine = there; },
		act: (path, name, body = {}) => send("POST", `${path}/DraftService.${name}`, body, ANY),
		load: () => all.vault.fetch("Orders", { expand: "items,products" }) };
}

const items = ({ status, body }) => {
	expect(status, JSON.stringify(body)).toBe(200);
	return (body.value ?? body.items).map((i) => [i.ID, i.product, i.quantity]).sort();
};
const plain = (body) => Object.fromEntries(Object.entries(body).filter(([name]) => !TIMES.includes(name)));

test("the same steps with and without the server have the same answers and the same result", async ({ baseURL, request }) => {
	const steps = async ({ send, get, act }) => {
		const seen = [];
		const see = ({ status, body }) => seen.push([status, body && !body.error ? plain(body) : ""]);
		see(await act(SAVED, "draftEdit", { PreserveChanges: true }));
		see(await get(SAVED));
		seen.push((await act(SAVED, "draftEdit", { PreserveChanges: true })).status);
		see(await send("PATCH", DRAFT, { title: "New title", customer_ID: 2 }, ANY));
		see(await send("PATCH", item(FIRST), { quantity: 99 }, ANY));
		see(await send("DELETE", item(SECOND), undefined, ANY));
		see(await send("POST", `${DRAFT}/items`, { ID: guid(9, 1), product: "New", quantity: 5 }));
		seen.push(items(await get(`${DRAFT}/items`)), items(await get(`${SAVED}/items`)));
		see(await get(SAVED));
		see(await get(`${DRAFT}/SiblingEntity`));
		seen.push((await get("Orders?$filter=IsActiveEntity eq false")).body.value.map(plain));
		see(await act(DRAFT, "draftPrepare"));
		see(await act(DRAFT, "draftActivate"));
		see(await get(DRAFT));
		see(await get(SAVED));
		seen.push(items(await get(`${SAVED}/items`)));
		return seen;
	};
	const first = await open(baseURL);
	const server = await steps(first), saved = await first.other("GET", `${SAVED}?$expand=items`);
	await request.post("/test/reset");
	const { vault, online, load, other, ...device } = await open(baseURL);
	await load();
	online(false);
	expect(await steps(device)).toEqual(server);
	expect(vault.state).toMatchObject({ drafts: 0, pending: 4 });
	online(true);
	expect(await vault.sync()).toMatchObject({ open: 0 });
	const now = await other("GET", `${SAVED}?$expand=items`);
	expect(items(now)).toEqual(items(saved));
	expect(plain({ ...now.body, items: 0 })).toEqual(plain({ ...saved.body, items: 0 }));
	expect((await other("GET", DRAFT)).status).toBe(404);
});

test("an unfinished draft stays on the device, over a sync and a restart; discarded, nothing is left", async ({ baseURL }) => {
	const entries = new Map();
	const { vault, send, act, online, other, load } = await open(baseURL, { store: memoryStore(entries) });
	await load();
	online(false);
	expect((await act(SAVED, "draftEdit")).status).toBe(201);
	await send("PATCH", DRAFT, { title: "half" });
	expect(vault.state).toMatchObject({ drafts: 1, pending: 0, changes: [] });
	online(true);
	expect(await vault.sync()).toEqual({ sent: 0, open: 0 });
	expect((await other("GET", SAVED)).body).toMatchObject({ title: "O'Neill board", HasDraftEntity: false });
	await expect(vault.reset()).rejects.toThrow("1 drafts are not saved yet");
	await vault.stop();

	const second = await open(baseURL, { store: memoryStore(entries) });
	second.online(false);
	expect((await second.get(DRAFT)).body.title).toBe("half");
	expect((await second.send("PATCH", SAVED, { title: "x" })).status).toBe(409);
	expect((await second.send("DELETE", DRAFT)).status).toBe(204);
	expect((await second.get(DRAFT)).status).not.toBe(200);
	expect((await second.get(SAVED)).body).toMatchObject({ title: "O'Neill board", HasDraftEntity: false });
	expect(items(await second.get(`${SAVED}/items`))).toHaveLength(3);
	expect(second.vault.state).toMatchObject({ drafts: 0, pending: 0 });
});

test("saved without a difference: nothing is sent", async ({ baseURL }) => {
	const { vault, send, act, online, load } = await open(baseURL);
	await load();
	online(false);
	await act(SAVED, "draftEdit");
	await send("PATCH", DRAFT, { title: "x" });
	await send("PATCH", DRAFT, { title: "O'Neill board" });
	expect((await act(DRAFT, "draftActivate")).status).toBe(200);
	expect(vault.state).toMatchObject({ drafts: 0, pending: 0 });
});

test("a new order starts as a draft and is sent once it is saved, with its items", async ({ baseURL }) => {
	const { vault, send, act, get, online, other, load } = await open(baseURL);
	await load();
	online(false);
	const { status, body } = await send("POST", "Orders", { title: "New", customer_ID: 2 });
	expect([status, body.IsActiveEntity, body.HasActiveEntity]).toEqual([201, false, false]);
	const draft = order(false, body.ID), saved = order(true, body.ID);
	expect((await send("POST", `${draft}/items`, { product: "Part 1", quantity: 1 })).status).toBe(201);
	expect((await send("POST", `${draft}/items`, { product: "Part 2", quantity: 2 })).body.IsActiveEntity).toBe(false);
	// which products a customer may order only the server knows
	expect((await get(`${draft}/products`)).status).toBe(504);
	expect((await get("Orders?$filter=title eq 'New'")).body.value).toHaveLength(0);
	expect((await act(draft, "draftActivate")).status).toBe(201);
	expect((await get("Orders?$filter=title eq 'New'")).body.value).toHaveLength(1);
	// edited again before it was sent
	expect((await act(saved, "draftEdit")).status).toBe(201);
	await send("PATCH", draft, { title: "Newer" });
	await send("POST", `${draft}/items`, { product: "Part 3", quantity: 3 });
	expect((await act(draft, "draftActivate")).status).toBe(200);
	online(true);
	expect(await vault.sync()).toMatchObject({ open: 0 });
	const { body: now } = await other("GET", `${saved}?$expand=items`);
	expect(now).toMatchObject({ title: "Newer", customer_ID: 2 });
	expect(now.items.map((i) => i.product).sort()).toEqual(["Part 1", "Part 2", "Part 3"]);
});

test("only an item changed, twice before the sync: the order goes as one", async ({ baseURL }) => {
	const { vault, send, act, online, other, load } = await open(baseURL);
	await load();
	online(false);
	for (const quantity of [7, 8]) {
		await act(SAVED, "draftEdit");
		await send("PATCH", item(FIRST), { quantity });
		await act(DRAFT, "draftActivate");
	}
	expect(vault.state.changes).toMatchObject([{ set: "Items", kind: "update", fields: [{ name: "quantity", mine: 8 }] }]);
	online(true);
	expect(await vault.sync()).toMatchObject({ open: 0 });
	expect(items(await other("GET", `${SAVED}/items`))).toEqual(
		[[FIRST, "Part 3", 8], [SECOND, "Part 4", 3], [THIRD, "Part 0", 6]]);
});

test("changed by someone else, only in an item: a conflict; keeping mine keeps their other items", async ({ baseURL }) => {
	const { vault, send, act, online, other, load } = await open(baseURL);
	await load();
	online(false);
	await act(SAVED, "draftEdit");
	await send("PATCH", item(FIRST), { quantity: 7 });
	await act(DRAFT, "draftActivate");
	await other("POST", `${SAVED}/DraftService.draftEdit`, {});
	await other("POST", `${DRAFT}/items`, { product: "Theirs", quantity: 1 });
	expect((await other("POST", `${DRAFT}/DraftService.draftActivate`, {})).status).toBe(200);
	online(true);
	expect(await vault.sync()).toMatchObject({ sent: 0 });
	expect(vault.state.conflicts).toBe(1);
	expect(items(await other("GET", `${SAVED}/items`))[0]).toEqual([FIRST, "Part 3", 0]);
	await vault.resolve(vault.state.changes.find((c) => c.state === "conflict").id, "mine");
	expect(await vault.sync()).toMatchObject({ open: 0 });
	const now = items(await other("GET", `${SAVED}/items`));
	expect(now).toHaveLength(4);
	expect(now[0]).toEqual([FIRST, "Part 3", 7]);
});

test("a conflict while the draft was open is noticed; taking the server's drops all of mine", async ({ baseURL }) => {
	const { vault, send, act, get, online, other, load } = await open(baseURL);
	await load();
	online(false);
	await act(SAVED, "draftEdit");
	await send("PATCH", DRAFT, { title: "mine" });
	await send("DELETE", item(SECOND));
	await other("PATCH", SAVED, { title: "theirs" });
	online(true);
	await vault.sync(); // loads theirs; the draft is still based on what it was
	await act(DRAFT, "draftActivate");
	await vault.sync();
	const conflict = vault.state.changes.find((c) => c.state === "conflict");
	expect(conflict).toMatchObject({ set: "Orders", fields: [{ name: "title", mine: "mine", server: "theirs" }] });
	await vault.resolve(conflict.id, "server");
	expect(vault.state).toMatchObject({ pending: 0, drafts: 0 });
	expect((await get(SAVED)).body.title).toBe("theirs");
	expect(items(await get(`${SAVED}/items`))).toHaveLength(3);
});

test("someone else is editing it: the change waits and goes with a later sync", async ({ baseURL }) => {
	const { vault, send, act, online, other, load } = await open(baseURL);
	await load();
	online(false);
	await act(SAVED, "draftEdit");
	await send("PATCH", DRAFT, { title: "mine" });
	await act(DRAFT, "draftActivate");
	await other("POST", `${SAVED}/DraftService.draftEdit`, {});
	online(true);
	expect(await vault.sync()).toEqual({ sent: 0, open: 1 });
	expect(vault.state).toMatchObject({ conflicts: 0, changes: [{ state: "pending", message: expect.stringContaining("draft") }] });
	await other("DELETE", DRAFT);
	expect(await vault.sync()).toEqual({ sent: 1, open: 0 });
	expect((await other("GET", SAVED)).body.title).toBe("mine");
});

test("the answer gets lost: the saved draft is not sent twice, and an empty change proves nothing", async ({ baseURL }) => {
	for (const reaches of [true, false]) {
		const { vault, scope, send, act, online, other, load } = await open(baseURL);
		await load();
		online(false);
		await act(SAVED, "draftEdit");
		await send("PATCH", item(FIRST), { quantity: reaches ? 40 : 41 });
		await act(DRAFT, "draftActivate");
		online(true);
		const { network } = scope;
		scope.network = async (input, init) => {
			if (init?.method !== "POST") return network(input, init);
			if (reaches) await (await network(input, init)).text();
			throw new TypeError("broken");
		};
		await expect(vault.sync()).rejects.toThrow("cannot be reached");
		scope.network = network;
		expect(await vault.sync()).toMatchObject({ open: 0 });
		expect(items(await other("GET", `${SAVED}/items`))[0]).toEqual([FIRST, "Part 3", reaches ? 40 : 41]);
	}
});

test("without the items on the device, or with a draft on the server, there is no local draft", async ({ baseURL }) => {
	const { vault, act, online, other } = await open(baseURL);
	await vault.fetch("Orders");
	online(false);
	expect((await act(SAVED, "draftEdit")).status).toBe(504);
	online(true);
	await other("POST", `${SAVED}/DraftService.draftEdit`, {});
	await vault.fetch("Orders", { expand: "items" });
	online(false);
	expect((await act(SAVED, "draftEdit")).status).toBe(409);
	expect(vault.state.drafts).toBe(0);
});

test("a changeset with a draft and another change: the other one is sent", async ({ baseURL }) => {
	const { vault, scope, act, get, online, load, other } = await open(baseURL);
	await load();
	online(false);
	await act(SAVED, "draftEdit");
	const patch = (path, body, id) => ["--c", "Content-Type: application/http", "Content-Transfer-Encoding: binary",
		`Content-ID: ${id}`, "", `PATCH ${path} HTTP/1.1`, "Content-Type: application/json", "", JSON.stringify(body)].join("\r\n");
	const body = ["--b", "Content-Type: multipart/mixed;boundary=c", "", patch(DRAFT, { title: "draft" }, 1),
		patch(order(true, guid(1, 5)), { title: "sent" }, 2), "--c--", "--b--", ""].join("\r\n");
	const response = await scope.fetch(new URL(`${DRAFTS}$batch`, baseURL).href, { method: "POST", body,
		headers: { "Content-Type": "multipart/mixed;boundary=b" } });
	expect(response.status).toBe(200);
	expect(vault.state).toMatchObject({ drafts: 1, pending: 1 });
	online(true);
	expect(await vault.sync()).toEqual({ sent: 1, open: 0 });
	expect((await other("GET", order(true, guid(1, 5)))).body.title).toBe("sent");
	expect((await get(DRAFT)).body.title).toBe("draft");
});

test("a service that has its own way to discard a draft (RAP) gets an error, not a draft it may refuse", async ({ baseURL }) => {
	const { vault, scope, send, act, online, load } = await open(baseURL);
	const { network } = scope;
	scope.network = async (input, init) => {
		const response = await network(input, init);
		if (!String(input).endsWith("$metadata")) return response;
		const edit = "<PropertyValue Property=\"EditAction\"";
		const discard = "<PropertyValue Property=\"DiscardAction\" String=\"ns.Discard\"/>";
		return new Response((await response.text()).replace(edit, `${discard}${edit}`));
	};
	await load();
	online(false);
	expect((await act(SAVED, "draftEdit")).status).toBe(501);
	expect((await send("POST", "Orders", { title: "New" })).status).toBe(501);
	expect(vault.state).toMatchObject({ drafts: 0, pending: 0 });
});
