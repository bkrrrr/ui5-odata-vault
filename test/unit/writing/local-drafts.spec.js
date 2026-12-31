// Edit, change, save and discard without the server: the draft is on the device, and what was saved is sent later.
import { expect, test } from "../../coverage/page.js";
import { DRAFTS, guid, multipart, openVault } from "../vault.js";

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

async function open(page, options) {
	const all = await openVault(page, { service: DRAFTS, ...options });
	return { ...all, act: (path, name, body = {}) => all.send("POST", `${path}/DraftService.${name}`, body, ANY),
		load: () => all.vault.fetch("Orders", { expand: "items,products" }) };
}

const items = ({ status, body }) => {
	expect(status, JSON.stringify(body)).toBe(200);
	return (body.value ?? body.items).map((i) => [i.ID, i.product, i.quantity]).sort();
};
const plain = (body) => Object.fromEntries(Object.entries(body).filter(([name]) => !TIMES.includes(name)));

test("the same steps with and without the server have the same answers and the same result", async ({ page, request }) => {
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
	const first = await open(page);
	const server = await steps(first), saved = await first.other.get(`${SAVED}?$expand=items`);
	await request.post("/test/reset");
	const { vault, online, load, other, ...device } = await open(page, { name: "device" });
	await load();
	await online(false);
	expect(await steps(device)).toEqual(server);
	expect(await vault.state()).toMatchObject({ drafts: 0, pending: 4 });
	await online(true);
	expect(await vault.sync()).toMatchObject({ open: 0 });
	const now = await other.get(`${SAVED}?$expand=items`);
	expect(items(now)).toEqual(items(saved));
	expect(plain({ ...now.body, items: 0 })).toEqual(plain({ ...saved.body, items: 0 }));
	expect((await other.get(DRAFT)).status).toBe(404);
});

test("an unfinished draft stays on the device, over a sync and a restart; discarded, nothing is left", async ({ page }) => {
	const { vault, send, act, online, other, load } = await open(page);
	await load();
	await online(false);
	expect((await act(SAVED, "draftEdit")).status).toBe(201);
	await send("PATCH", DRAFT, { title: "half" });
	expect(await vault.state()).toMatchObject({ drafts: 1, pending: 0, changes: [] });
	await online(true);
	expect(await vault.sync()).toEqual({ sent: 0, open: 0 });
	expect((await other.get(SAVED)).body).toMatchObject({ title: "O'Neill board", HasDraftEntity: false });
	await expect(vault.reset()).rejects.toThrow("1 drafts are not saved yet");
	await vault.stop();

	const second = await open(page);
	await second.online(false);
	expect((await second.get(DRAFT)).body.title).toBe("half");
	expect((await second.send("PATCH", SAVED, { title: "x" })).status).toBe(409);
	expect((await second.send("DELETE", DRAFT)).status).toBe(204);
	expect((await second.get(DRAFT)).status).not.toBe(200);
	expect((await second.get(SAVED)).body).toMatchObject({ title: "O'Neill board", HasDraftEntity: false });
	expect(items(await second.get(`${SAVED}/items`))).toHaveLength(3);
	expect(await second.vault.state()).toMatchObject({ drafts: 0, pending: 0 });
});

test("saved without a difference: nothing is sent", async ({ page }) => {
	const { vault, send, act, online, load } = await open(page);
	await load();
	await online(false);
	await act(SAVED, "draftEdit");
	await send("PATCH", DRAFT, { title: "x" });
	await send("PATCH", DRAFT, { title: "O'Neill board" });
	expect((await act(DRAFT, "draftActivate")).status).toBe(200);
	expect(await vault.state()).toMatchObject({ drafts: 0, pending: 0 });
});

test("a new order starts as a draft and is sent once it is saved, with its items", async ({ page }) => {
	const { vault, send, act, get, online, other, load } = await open(page);
	await load();
	await online(false);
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
	await online(true);
	expect(await vault.sync()).toMatchObject({ open: 0 });
	const { body: now } = await other.get(`${saved}?$expand=items`);
	expect(now).toMatchObject({ title: "Newer", customer_ID: 2 });
	expect(now.items.map((i) => i.product).sort()).toEqual(["Part 1", "Part 2", "Part 3"]);
});

test("only an item changed, twice before the sync: the order goes as one", async ({ page }) => {
	const { vault, send, act, online, other, load } = await open(page);
	await load();
	await online(false);
	for (const quantity of [7, 8]) {
		await act(SAVED, "draftEdit");
		await send("PATCH", item(FIRST), { quantity });
		await act(DRAFT, "draftActivate");
	}
	expect((await vault.state()).changes).toMatchObject([{ set: "Items", kind: "update", fields: [{ name: "quantity", mine: 8 }] }]);
	await online(true);
	expect(await vault.sync()).toMatchObject({ open: 0 });
	expect(items(await other.get(`${SAVED}/items`))).toEqual(
		[[FIRST, "Part 3", 8], [SECOND, "Part 4", 3], [THIRD, "Part 0", 6]]);
});

test("changed by someone else, only in an item: a conflict; keeping mine keeps their other items", async ({ page }) => {
	const { vault, send, act, online, other, load } = await open(page);
	await load();
	await online(false);
	await act(SAVED, "draftEdit");
	await send("PATCH", item(FIRST), { quantity: 7 });
	await act(DRAFT, "draftActivate");
	await other.send("POST", `${SAVED}/DraftService.draftEdit`, {});
	await other.send("POST", `${DRAFT}/items`, { product: "Theirs", quantity: 1 });
	expect((await other.send("POST", `${DRAFT}/DraftService.draftActivate`, {})).status).toBe(200);
	await online(true);
	expect(await vault.sync()).toMatchObject({ sent: 0 });
	expect((await vault.state()).conflicts).toBe(1);
	expect(items(await other.get(`${SAVED}/items`))[0]).toEqual([FIRST, "Part 3", 0]);
	await vault.resolve((await vault.state()).changes.find((c) => c.state === "conflict").id, "mine");
	expect(await vault.sync()).toMatchObject({ open: 0 });
	const now = items(await other.get(`${SAVED}/items`));
	expect(now).toHaveLength(4);
	expect(now[0]).toEqual([FIRST, "Part 3", 7]);
});

test("a conflict while the draft was open is noticed; taking the server's drops all of mine", async ({ page }) => {
	const { vault, send, act, get, online, other, load } = await open(page);
	await load();
	await online(false);
	await act(SAVED, "draftEdit");
	await send("PATCH", DRAFT, { title: "mine" });
	await send("DELETE", item(SECOND));
	await other.send("PATCH", SAVED, { title: "theirs" });
	await online(true);
	await vault.sync(); // loads theirs; the draft is still based on what it was
	await act(DRAFT, "draftActivate");
	await vault.sync();
	const conflict = (await vault.state()).changes.find((c) => c.state === "conflict");
	expect(conflict).toMatchObject({ set: "Orders", fields: [{ name: "title", mine: "mine", server: "theirs" }] });
	await vault.resolve(conflict.id, "server");
	expect(await vault.state()).toMatchObject({ pending: 0, drafts: 0 });
	expect((await get(SAVED)).body.title).toBe("theirs");
	expect(items(await get(`${SAVED}/items`))).toHaveLength(3);
});

test("someone else is editing it: the change waits and goes with a later sync", async ({ page }) => {
	const { vault, send, act, online, other, load } = await open(page);
	await load();
	await online(false);
	await act(SAVED, "draftEdit");
	await send("PATCH", DRAFT, { title: "mine" });
	await act(DRAFT, "draftActivate");
	await other.send("POST", `${SAVED}/DraftService.draftEdit`, {});
	await online(true);
	expect(await vault.sync()).toEqual({ sent: 0, open: 1 });
	expect(await vault.state()).toMatchObject({ conflicts: 0, changes: [{ state: "pending", message: expect.stringContaining("draft") }] });
	await other.send("DELETE", DRAFT);
	expect(await vault.sync()).toEqual({ sent: 1, open: 0 });
	expect((await other.get(SAVED)).body.title).toBe("mine");
});

test("the answer gets lost: the saved draft is not sent twice, and an empty change proves nothing", async ({ page }) => {
	for (const reaches of [true, false]) {
		const { vault, network, send, act, online, other, load } = await open(page, { name: `reaches ${reaches}` });
		await load();
		await online(false);
		await act(SAVED, "draftEdit");
		await send("PATCH", item(FIRST), { quantity: reaches ? 40 : 41 });
		await act(DRAFT, "draftActivate");
		await online(true);
		const mend = await network(async ({ method }, pass) => {
			if (method !== "POST") return pass();
			if (reaches) await pass();
			return null;
		});
		await expect(vault.sync()).rejects.toThrow("cannot be reached");
		await mend();
		expect(await vault.sync()).toMatchObject({ open: 0 });
		expect(items(await other.get(`${SAVED}/items`))[0]).toEqual([FIRST, "Part 3", reaches ? 40 : 41]);
	}
});

test("without the items on the device, or with a draft on the server, there is no local draft", async ({ page }) => {
	const { vault, act, online, other } = await open(page);
	await vault.fetch("Orders");
	await online(false);
	expect((await act(SAVED, "draftEdit")).status).toBe(504);
	await online(true);
	await other.send("POST", `${SAVED}/DraftService.draftEdit`, {});
	await vault.fetch("Orders", { expand: "items" });
	await online(false);
	expect((await act(SAVED, "draftEdit")).status).toBe(409);
	expect((await vault.state()).drafts).toBe(0);
});

test("a changeset with a draft and another change: the other one is sent", async ({ page }) => {
	const { vault, sendText, act, get, online, load, other } = await open(page);
	await load();
	await online(false);
	await act(SAVED, "draftEdit");
	const patch = (path, body, id) => ["Content-Type: application/http", "Content-Transfer-Encoding: binary",
		`Content-ID: ${id}`, "", `PATCH ${path} HTTP/1.1`, "Content-Type: application/json", "", JSON.stringify(body)].join("\r\n");
	const set = multipart("c", [patch(DRAFT, { title: "draft" }, 1), patch(order(true, guid(1, 5)), { title: "sent" }, 2)]);
	const body = multipart("b", [`Content-Type: multipart/mixed;boundary=c\r\n\r\n${set}`]);
	expect((await sendText("$batch", body, "multipart/mixed;boundary=b")).status).toBe(200);
	expect(await vault.state()).toMatchObject({ drafts: 1, pending: 1 });
	await online(true);
	expect(await vault.sync()).toEqual({ sent: 1, open: 0 });
	expect((await other.get(order(true, guid(1, 5)))).body.title).toBe("sent");
	expect((await get(DRAFT)).body.title).toBe("draft");
});

test("a service that has its own way to discard a draft (RAP) gets an error, not a draft it may refuse", async ({ page }) => {
	const { vault, network, send, act, online, load } = await open(page);
	await network(async ({ url }, pass) => {
		const { response } = await pass();
		if (!url.endsWith("$metadata")) return { response };
		const edit = "<PropertyValue Property=\"EditAction\"";
		const discard = "<PropertyValue Property=\"DiscardAction\" String=\"ns.Discard\"/>";
		return { response, body: (await response.text()).replace(edit, `${discard}${edit}`) };
	});
	await load();
	await online(false);
	expect((await act(SAVED, "draftEdit")).status).toBe(501);
	expect((await send("POST", "Orders", { title: "New" })).status).toBe(501);
	expect(await vault.state()).toMatchObject({ drafts: 0, pending: 0 });
});
