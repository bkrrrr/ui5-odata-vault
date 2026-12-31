// Drafts that were started on the server are changed, saved or discarded without it.
import { expect, test } from "../../counting/page.js";
import { DRAFTS, guid, openVault } from "../vault.js";

const ID = guid(1, 4); // order 1003: three items, customer 4
const [FIRST, SECOND] = [30, 31].map((n) => guid(2, n));
const order = (active, id = ID) => `Orders(ID=${id},IsActiveEntity=${active})`;
const item = (id, active = false) => `Items(ID=${id},IsActiveEntity=${active})`;
const SAVED = order(true), DRAFT = order(false);
const ANY = { "If-Match": "*" };
// CAP sends the last two differently for rows in an $expand
const TIMES = ["createdAt", "modifiedAt", "modifiedBy", "@odata.etag", "@odata.context", "DraftMessages",
	"DraftAdministrativeData_DraftUUID", "HasDraftEntity"];

test.beforeEach(async ({ request }) => {
	expect((await request.post("/test/reset")).status()).toBe(204);
});

async function open(page, options) {
	const all = await openVault(page, { service: DRAFTS, ...options });
	return { ...all, act: (path, name, body = {}) => all.send("POST", `${path}/DraftService.${name}`, body, ANY),
		load: async () => {
			await all.vault.fetch("Orders", { expand: "items" });
			await all.vault.fetch("Orders", { name: "Drafts", filter: "IsActiveEntity eq false", expand: "items" });
		} };
}

const items = ({ status, body }) => {
	expect(status, JSON.stringify(body)).toBe(200);
	return (body.value ?? body.items).map((i) => [i.ID, i.product, i.quantity]).sort();
};
const plain = (body) => Object.fromEntries(Object.entries(body).filter(([name]) => !TIMES.includes(name)));

/** A vault without the server, with a draft of order 1003 that was started there */
async function started(page, options) {
	const all = await open(page, options);
	expect((await all.act(SAVED, "draftEdit", { PreserveChanges: true })).status).toBe(201);
	await all.load();
	await all.online(false);
	return all;
}

test("changed and saved offline: the same answers and the same result as with the server", async ({ page, request }) => {
	const steps = async ({ send, get, act }) => {
		const seen = [];
		const see = ({ status, body }) => seen.push([status, body && !body.error ? plain(body) : ""]);
		see(await send("PATCH", DRAFT, { title: "New title" }, ANY));
		see(await send("PATCH", item(FIRST), { quantity: 99 }, ANY));
		see(await send("DELETE", item(SECOND), undefined, ANY));
		see(await send("POST", `${DRAFT}/items`, { ID: guid(9, 1), product: "New", quantity: 5 }));
		see(await get(SAVED));
		see(await act(DRAFT, "draftPrepare"));
		see(await act(DRAFT, "draftActivate"));
		see(await get(DRAFT));
		see(await get(SAVED));
		seen.push(items(await get(`${SAVED}/items`)), (await get("Orders?$filter=IsActiveEntity eq false")).body.value);
		seen.push((await get("Orders/$count")).body);
		return seen;
	};
	const first = await open(page);
	await first.act(SAVED, "draftEdit", {});
	const server = await steps(first), saved = await first.other.get(`${SAVED}?$expand=items`);
	await request.post("/test/reset");
	const { vault, online, other, act, ...device } = await started(page, { name: "device" });
	expect(await steps({ ...device, act })).toEqual(server);
	expect((await vault.state()).pending).toBe(5);
	expect((await vault.state()).changes.at(-1)).toMatchObject({ kind: "activate", title: "New title", state: "pending" });
	expect((await act(SAVED, "draftEdit")).status).toBe(409);
	await online(true);
	expect(await vault.sync()).toEqual({ sent: 5, open: 0 });
	const now = await other.get(`${SAVED}?$expand=items`);
	expect(items(now)).toEqual(items(saved));
	expect(plain({ ...now.body, items: 0 })).toEqual(plain({ ...saved.body, items: 0 }));
	expect((await other.get(DRAFT)).status).toBe(404);
	expect((await act(SAVED, "draftEdit")).status).toBe(201);
});

test("saved without a change, and a new order that was started on the server", async ({ page }) => {
	const { vault, send, act, get, online, other, load } = await open(page);
	const { body: { ID: id } } = await send("POST", "Orders", { title: "New" });
	await load();
	await online(false);
	expect((await get(order(false, id))).status).toBe(200);
	expect((await act(order(false, id), "draftActivate")).status).toBe(201);
	expect((await get(order(true, id))).body).toMatchObject({ title: "New", HasDraftEntity: false });
	await online(true);
	expect(await vault.sync()).toEqual({ sent: 1, open: 0 });
	expect((await other.get(order(true, id))).body.title).toBe("New");
});

test("discarded offline: the server's draft goes, and the order can be edited at once", async ({ page }) => {
	const { vault, send, act, get, online, other } = await started(page);
	await send("PATCH", DRAFT, { title: "gone" });
	expect((await send("DELETE", DRAFT)).status).toBe(204);
	expect((await get(SAVED)).body).toMatchObject({ title: "O'Neill board", HasDraftEntity: false });
	expect((await act(SAVED, "draftEdit")).status).toBe(201);
	await send("PATCH", DRAFT, { title: "second try" });
	expect((await act(DRAFT, "draftActivate")).status).toBe(200);
	await online(true);
	expect(await vault.sync()).toMatchObject({ open: 0 });
	expect((await other.get(SAVED)).body).toMatchObject({ title: "second try", HasDraftEntity: false });
});

test("a change of the draft is not taken: it is not saved without it", async ({ page }) => {
	const { vault, send, act, get, online, other } = await started(page);
	await send("PATCH", DRAFT, { title: "from here" });
	await act(DRAFT, "draftActivate");
	await other.send("PATCH", DRAFT, { title: "from another device" });
	await online(true);
	expect(await vault.sync()).toEqual({ sent: 0, open: 2 });
	expect((await other.get(SAVED)).body.title).toBe("O'Neill board");
	await vault.resolve((await vault.state()).changes.find((c) => c.state === "conflict").id, "server");
	expect((await vault.state()).pending).toBe(0);
	expect((await get(DRAFT)).body.title).toBe("from another device");
	expect((await get(SAVED)).body.title).toBe("O'Neill board");
});

test("the service refuses to save: it is a draft again, is corrected and saved", async ({ page }) => {
	const { vault, network, send, act, get, online, other } = await started(page);
	await send("PATCH", DRAFT, { title: "wrong" });
	await act(DRAFT, "draftActivate");
	expect((await get(DRAFT)).status).toBe(404);
	await online(true);
	const allow = await network(({ body }, pass) => (body.includes("draftActivate")
		? { status: 400, json: { error: { message: "The title is wrong" } } } : pass()));
	expect(await vault.sync()).toEqual({ sent: 1, open: 1 });
	expect((await vault.state()).changes).toMatchObject([{ kind: "activate", state: "rejected", message: "The title is wrong" }]);
	expect((await get(DRAFT)).body.title).toBe("wrong");
	await allow();
	await online(false);
	await send("PATCH", DRAFT, { title: "right" });
	expect((await act(DRAFT, "draftActivate")).status).toBe(200);
	await online(true);
	expect(await vault.sync()).toEqual({ sent: 2, open: 0 });
	expect((await other.get(SAVED)).body.title).toBe("right");
});

test("the answer to saving gets lost: it is not sent twice", async ({ page }) => {
	for (const reaches of [true, false]) {
		const { vault, network, act, online, other } = await started(page, { name: `reaches ${reaches}` });
		await act(DRAFT, "draftActivate");
		await online(true);
		const mend = await network(async ({ method }, pass) => {
			if (method !== "POST") return pass();
			if (reaches) await pass();
			return null;
		});
		await expect(vault.sync()).rejects.toThrow("cannot be reached");
		await mend();
		expect(await vault.sync()).toEqual({ sent: 1, open: 0 });
		expect((await other.get(DRAFT)).status).toBe(404);
	}
});
