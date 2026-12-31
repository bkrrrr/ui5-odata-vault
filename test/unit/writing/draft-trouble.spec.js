// Drafts that are saved on the device while the server's data goes its own way.
import { expect, test } from "../../counting/page.js";
import { DRAFTS, guid, openVault } from "../vault.js";

const ID = guid(1, 4); // order 1003: three items, customer 4
const [FIRST, SECOND] = [30, 31].map((n) => guid(2, n));
const order = (active) => `Orders(ID=${ID},IsActiveEntity=${active})`;
const item = (id, active = false) => `Items(ID=${id},IsActiveEntity=${active})`;
const SAVED = order(true), DRAFT = order(false);
const ANY = { "If-Match": "*" };

test.beforeEach(async ({ request }) => {
	expect((await request.post("/test/reset")).status()).toBe(204);
});

/** A vault with all orders and their items, without the server */
async function open(page) {
	const all = await openVault(page, { service: DRAFTS });
	await all.vault.fetch("Orders", { expand: "items" });
	await all.online(false);
	const as = (client) => (path, name) => client.send("POST", `${path}/DraftService.${name}`, {}, ANY);
	return { ...all, act: as(all), someoneElse: as(all.other),
		products: async () => (await all.other.get(`${SAVED}/items`)).body.value.map((i) => [i.product, i.quantity]).sort() };
}

test("two items are gone on the server, one changed and one deleted here: mine brings back the changed one", async ({ page }) => {
	const { vault, send, act, someoneElse, other, online, products } = await open(page);
	await act(SAVED, "draftEdit");
	await send("PATCH", item(FIRST), { quantity: 7 });
	await send("DELETE", item(SECOND));
	await act(DRAFT, "draftActivate");
	await someoneElse(SAVED, "draftEdit");
	for (const id of [FIRST, SECOND]) await other.send("DELETE", item(id));
	expect((await someoneElse(DRAFT, "draftActivate")).status).toBe(200);
	expect(await products()).toHaveLength(1);
	await online(true);
	await vault.sync();
	await vault.update(); // they are gone here too
	const conflict = (await vault.state()).changes.find((c) => c.state === "conflict");
	await vault.resolve(conflict.id, "mine");
	expect(await vault.sync()).toMatchObject({ open: 0 });
	expect(await products()).toEqual(expect.arrayContaining([["Part 3", 7]]));
	expect(await products()).toHaveLength(2);
});

test("the service does not take the changes of a draft: no draft is left there", async ({ page }) => {
	const { vault, network, send, act, other, online } = await open(page);
	await act(SAVED, "draftEdit");
	await send("PATCH", DRAFT, { title: "mine" });
	await act(DRAFT, "draftActivate");
	await online(true);
	await network(({ method, body }, pass) => (method === "POST" && body.includes("PATCH ") ? { status: 400, body: "" } : pass()));
	expect(await vault.sync()).toEqual({ sent: 0, open: 1 });
	expect((await vault.state()).changes).toMatchObject([{ state: "rejected" }]);
	expect((await other.get(DRAFT)).status).toBe(404);
	expect((await other.get(SAVED)).body.title).not.toBe("mine");
});

test("edited again before the first change was sent: the second one makes no conflict", async ({ page }) => {
	const { vault, send, act, other, online } = await open(page);
	for (const title of ["first", "second"]) {
		await act(SAVED, "draftEdit");
		await send("PATCH", DRAFT, { title });
		if (title === "first") await act(DRAFT, "draftActivate");
	}
	await online(true);
	expect((await vault.sync()).sent).toBe(1);
	expect((await other.get(SAVED)).body.title).toBe("first");
	await act(DRAFT, "draftActivate");
	expect(await vault.sync()).toEqual({ sent: 1, open: 0 });
	expect((await other.get(SAVED)).body.title).toBe("second");
});

/** ... and a draft that was begun on the server */
async function openWithDraft(page) {
	const all = await open(page);
	await all.online(true);
	await all.someoneElse(SAVED, "draftEdit");
	await all.vault.fetch("Orders", { name: "Drafts", filter: "IsActiveEntity eq false", expand: "items" });
	await all.online(false);
	return all;
}

test("saved here, discarded there: that is said, and nothing breaks", async ({ page }) => {
	const { vault, act, other, online } = await openWithDraft(page);
	expect((await act(DRAFT, "draftActivate")).status).toBe(200);
	await other.send("DELETE", DRAFT);
	await online(true);
	await vault.update();
	expect((await vault.state()).pending).toBe(1);
	await vault.sync();
	const [left] = (await vault.state()).changes;
	if (left) await vault.resolve(left.id, "server");
	expect((await vault.state()).pending).toBe(0);
});

test("changed here, discarded there: it cannot be saved any more", async ({ page }) => {
	const { vault, send, act, other, online } = await openWithDraft(page);
	await send("PATCH", DRAFT, { title: "mine" });
	await other.send("DELETE", DRAFT);
	await online(true);
	await vault.update();
	await online(false);
	expect(await act(DRAFT, "draftActivate")).toMatchObject({ status: 409,
		body: { error: { message: expect.stringContaining("not on the server any more") } } });
});

test("the answer to saving a draft with a picture gets lost: it is not sent twice", async ({ page }) => {
	const { vault, network, send, upload, other, online } = await openVault(page, { service: DRAFTS });
	const product = (active) => `Products(ID=${guid(3, 1)},IsActiveEntity=${active})`;
	await vault.fetch("Products", { expand: "parts", media: ["image", "parts/photo"] });
	await online(false);
	await send("POST", `${product(true)}/DraftService.draftEdit`, {}, ANY);
	await send("PATCH", product(false), { name: "New name" });
	expect(await upload(`${product(false)}/image`, [1, 2, 3])).toBe(204);
	await send("POST", `${product(false)}/DraftService.draftActivate`, {}, ANY);
	await online(true);
	const mend = await network(async ({ method, body }, pass) => {
		const answer = await pass();
		return method === "POST" && body.includes("draftActivate") ? null : answer;
	});
	await expect(vault.sync()).rejects.toThrow("cannot be reached");
	await mend();
	expect(await vault.sync()).toMatchObject({ open: 0 });
	expect((await other.get(product(true))).body.name).toBe("New name");
	expect((await other.file(`${product(true)}/image`)).bytes).toBe("010203");
});
