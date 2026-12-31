// Images and files that are uploaded while offline: shown at once, sent as they are, and saved with their draft.
import { expect, test } from "../../coverage/page.js";
import { DRAFTS, PICTURES, guid, openVault, watchStore } from "../vault.js";

const [FIRST, SECOND] = [1, 2].map((n) => `Products(${guid(3, n)})`);
const PART = `Parts(${guid(4, 1)})`;
const product = (n, active) => `Products(ID=${guid(3, n)},IsActiveEntity=${active})`;
const part = (n, active) => `Parts(ID=${guid(4, n)},IsActiveEntity=${active})`;
const media = ["image", "parts/photo"];
/** Every byte there is, and more than CAP takes as JSON */
const photo = (first, size = 200_000) => Uint8Array.from({ length: size }, (_, i) => (i ? i % 256 : first));
const expected = (first, size, type = "image/webp") => ({ status: 200, type, bytes: Buffer.from(photo(first, size)).toString("hex") });
const NONE = { status: 204, type: null, bytes: "" };

test.beforeEach(async ({ request }) => {
	expect((await request.post("/test/reset")).status()).toBe(204);
});

async function open(page, service = PICTURES) {
	const all = await openVault(page, { service });
	await all.vault.fetch("Products", { expand: "parts", media });
	return { ...all, kinds: async () => (await all.vault.state()).changes.map((c) => `${c.kind} ${c.state}`) };
}

test("an uploaded image is there at once, survives a restart, and arrives byte by byte", async ({ page }) => {
	const first = await open(page);
	await first.online(false);
	expect(await first.upload(`${FIRST}/image`, photo(1))).toBe(204);
	expect(await first.upload(`${PART}/photo`, photo(2), "image/png")).toBe(204);
	expect(await first.remove(`${SECOND}/image`)).toBe(204);
	await first.vault.stop();

	const next = await openVault(page, { service: PICTURES });
	await next.online(false);
	const { body } = await next.send("GET", `${PICTURES}${FIRST}?$expand=parts`);
	expect(body.imageType).toBe("image/webp");
	expect(body["image@odata.mediaReadLink"]).toBe(`data:image/webp;base64,${Buffer.from(photo(1)).toString("base64")}`);
	expect(body).not.toHaveProperty("image");
	expect((await next.vault.state()).changes.map(({ kind, title, fields: [f] }) => [kind, title, f.mine])).toEqual([
		["upload", "Product 1", "image/webp, 196 KB"], ["upload", expect.any(String), "image/png, 196 KB"], ["upload", "Product 2", null]]);
	await next.online(true);
	expect(await next.vault.sync()).toEqual({ sent: 3, open: 0 });
	expect(await first.other.file(`${FIRST}/image`)).toEqual(expected(1));
	expect(await first.other.file(`${PART}/photo`)).toEqual(expected(2, undefined, "image/png"));
	expect(await first.other.file(`${SECOND}/image`)).toMatchObject(NONE);
	expect((await first.other.get(FIRST)).body.imageType).toBe("image/webp");
});

test("the last upload counts; other changes of the row go first and make no conflict", async ({ page }) => {
	const { vault, upload, send, online, other, file, kinds } = await open(page);
	await online(false);
	await upload(`${FIRST}/image`, photo(1));
	await upload(`${FIRST}/image`, photo(2));
	expect((await send("PATCH", FIRST, { name: "changed" })).status).toBe(200);
	expect(await kinds()).toEqual(["upload pending", "update pending"]);
	await online(true);
	expect(await vault.sync()).toEqual({ sent: 2, open: 0 });
	expect(await other.file(`${FIRST}/image`)).toEqual(expected(2));
	expect((await other.get(FIRST)).body).toMatchObject({ name: "changed", imageType: "image/webp" });
	await online(false);
	expect(await file(`${FIRST}/image`)).toEqual(expected(2));
	// the version after it is known: the next change is no conflict
	await send("PATCH", FIRST, { name: "again" });
	await online(true);
	expect(await vault.sync()).toEqual({ sent: 1, open: 0 });
});

test("a file that is removed with the row's fields is not uploaded any more", async ({ page }) => {
	const { vault, upload, send, online, other, file, kinds } = await open(page);
	await online(false);
	await upload(`${FIRST}/image`, photo(1));
	await send("PATCH", FIRST, { image: null });
	expect(await kinds()).toEqual(["update pending"]);
	expect(await file(`${FIRST}/image`)).toMatchObject(NONE);
	await online(true);
	expect(await vault.sync()).toEqual({ sent: 1, open: 0 });
	expect(await other.file(`${FIRST}/image`)).toMatchObject(NONE);
});

test("a new record's image follows it; a deleted record takes its upload along", async ({ page }) => {
	const { vault, upload, send, online, other } = await open(page);
	await online(false);
	const { body: { ID } } = await send("POST", "Products", { name: "new" });
	expect(await upload(`Products(${ID})/image`, photo(3))).toBe(204);
	await upload(`${SECOND}/image`, photo(4));
	expect((await send("DELETE", SECOND)).status).toBe(204);
	expect(await upload(`${SECOND}/image`, photo(4))).toBe(404);
	expect((await vault.state()).pending).toBe(3);
	await online(true);
	expect(await vault.sync()).toEqual({ sent: 3, open: 0 });
	expect(await other.file(`Products(${ID})/image`)).toEqual(expected(3));
	expect((await other.file(`${SECOND}/image`)).status).toBe(404);
});

for (const choice of ["mine", "server"]) {
	test(`changed on the server too: a conflict, solved with ${choice}`, async ({ page }) => {
		const { vault, upload, other, online, file, send } = await open(page);
		await online(false);
		await upload(`${FIRST}/image`, photo(1));
		await send("PATCH", SECOND, { name: "goes on" });
		expect(await other.upload(`${FIRST}/image`, photo(9))).toBe(204);
		await online(true);
		expect(await vault.sync()).toEqual({ sent: 1, open: 1 });
		expect((await vault.state()).changes[0]).toMatchObject({ kind: "upload", state: "conflict", deleted: false });
		await vault.resolve((await vault.state()).changes[0].id, choice);
		expect((await vault.sync()).open).toBe(0);
		const wanted = expected(choice === "mine" ? 1 : 9);
		expect(await other.file(`${FIRST}/image`)).toEqual(wanted);
		await online(false);
		expect(await file(`${FIRST}/image`)).toEqual(wanted);
	});
}

test("dropping an upload keeps the new items of its record", async ({ page }) => {
	const { vault, upload, other, online, send, kinds } = await open(page);
	await online(false);
	await upload(`${FIRST}/image`, photo(1));
	await other.upload(`${FIRST}/image`, photo(9));
	await online(true);
	await vault.sync();
	await online(false);
	expect((await send("POST", `${FIRST}/parts`, {})).status).toBe(201);
	await vault.resolve((await vault.state()).changes[0].id, "server");
	expect(await kinds()).toEqual(["create pending"]);
});

test("the record was deleted on the server: only dropping the upload is possible", async ({ page }) => {
	const { vault, upload, online, other } = await open(page);
	await online(false);
	await upload(`${SECOND}/image`, photo(1));
	await other.send("DELETE", SECOND);
	await online(true);
	await vault.sync();
	const [{ id, state, deleted }] = (await vault.state()).changes;
	expect([state, deleted]).toEqual(["conflict", true]);
	await expect(vault.resolve(id, "mine")).rejects.toThrow("deleted on the server");
	await vault.resolve(id, "server");
	expect((await vault.state()).pending).toBe(0);
});

for (const arrives of [true, false]) {
	test(`the answer gets lost, the image ${arrives ? "had arrived" : "had not"}: it is there once, without a conflict`, async ({ page }) => {
		const { vault, network, upload, online, other, send } = await open(page);
		await online(false);
		await upload(`${FIRST}/image`, photo(1));
		await online(true);
		const puts = [];
		await network(async ({ method, url }, pass) => {
			if (method !== "PUT") return pass();
			puts.push(url);
			if (puts.length > 1) return pass();
			if (arrives) await pass();
			return null;
		});
		await expect(vault.sync()).rejects.toThrow("cannot be reached");
		await online(false);
		expect(await upload(`${FIRST}/image`, photo(2))).toBe(409); // it may be there already
		expect((await send("PATCH", FIRST, { name: "x" })).status).toBe(409);
		await online(true);
		expect(await vault.sync()).toEqual({ sent: 1, open: 0 });
		expect(puts).toHaveLength(arrives ? 1 : 2);
		expect(await other.file(`${FIRST}/image`)).toEqual(expected(1));
	});
}

test("a refused upload says why and lets the others go", async ({ page }) => {
	const { vault, network, upload, online, other } = await open(page);
	await online(false);
	await upload(`${FIRST}/image`, photo(1));
	await upload(`${SECOND}/image`, photo(2));
	await online(true);
	await network(({ method, url }, pass) => (method === "PUT" && url.includes(FIRST)
		? { status: 413, json: { error: { message: "Too big" } } } : pass()));
	expect(await vault.sync()).toEqual({ sent: 1, open: 1 });
	expect((await vault.state()).changes[0]).toMatchObject({ state: "rejected", message: "Too big" });
	expect(await other.file(`${SECOND}/image`)).toEqual(expected(2));
});

test("a waiting photo is written to the store once", async ({ page }) => {
	const { upload, send, online } = await open(page);
	const written = await watchStore(page, "change|", "upload");
	await online(false);
	await upload(`${FIRST}/image`, photo(1));
	expect(await written()).toBe(1);
	await send("PATCH", SECOND, { name: "other" });
	expect(await written()).toBe(0);
});

// ---------- drafts ----------

test("Edit takes the images along; a draft's image is only the draft's until it is saved", async ({ page }) => {
	const { vault, send, upload, file, other, online, kinds } = await open(page, DRAFTS);
	await online(false);
	const before = await file(`${product(1, true)}/image`);
	expect((await send("POST", `${product(1, true)}/DraftService.draftEdit`, {})).status).toBe(201);
	expect(await file(`${product(1, false)}/image`)).toEqual(before);
	expect(await upload(`${product(1, false)}/image`, photo(1))).toBe(204);
	expect(await upload(`${product(1, true)}/image`, photo(1))).toBe(409);
	expect(await file(`${product(1, true)}/image`)).toEqual(before);
	expect(await vault.state()).toMatchObject({ pending: 0, drafts: 1 });
	expect((await send("POST", `${product(1, false)}/DraftService.draftActivate`, {})).status).toBe(200);
	expect(await file(`${product(1, true)}/image`)).toEqual(expected(1));
	expect(await kinds()).toEqual(["update pending"]);
	await online(true);
	expect(await vault.sync()).toEqual({ sent: 1, open: 0 });
	expect(await other.file(`${product(1, true)}/image`)).toEqual(expected(1));
});

test("a draft with a photo of an item, a removed image and a field: all of it arrives", async ({ page }) => {
	const { vault, send, upload, remove, file, other, online } = await open(page, DRAFTS);
	const second = await other.file(`${part(2, true)}/photo`);
	await online(false);
	await send("POST", `${product(1, true)}/DraftService.draftEdit`, {});
	await send("PATCH", product(1, false), { name: "edited" });
	await remove(`${product(1, false)}/image`);
	await upload(`${part(1, false)}/photo`, photo(5), "image/png");
	await send("POST", `${product(1, false)}/DraftService.draftActivate`, {});
	const check = async (get) => {
		expect(await get(`${product(1, true)}/image`)).toMatchObject(NONE);
		expect(await get(`${part(1, true)}/photo`)).toEqual(expected(5, undefined, "image/png"));
		expect(await get(`${part(2, true)}/photo`)).toEqual(second);
	};
	await check(file);
	await online(true);
	expect((await vault.sync()).open).toBe(0);
	await check(other.file);
	expect((await other.get(product(1, true))).body.name).toBe("edited");
	await online(false);
	await check(file);
});

test("a new draft with images is one new record", async ({ page }) => {
	const { vault, send, upload, other, online } = await open(page, DRAFTS);
	await online(false);
	const { body: { ID } } = await send("POST", "Products", { name: "new" });
	const key = (active) => `Products(ID=${ID},IsActiveEntity=${active})`;
	const { body: item } = await send("POST", `${key(false)}/parts`, {});
	await upload(`${key(false)}/image`, photo(1));
	await upload(`Parts(ID=${item.ID},IsActiveEntity=false)/photo`, photo(2), "image/png");
	expect((await send("POST", `${key(false)}/DraftService.draftActivate`, {})).status).toBe(201);
	await online(true);
	expect((await vault.sync()).open).toBe(0);
	expect(await other.file(`${key(true)}/image`)).toEqual(expected(1));
	expect(await other.file(`Parts(ID=${item.ID},IsActiveEntity=true)/photo`)).toEqual(expected(2, undefined, "image/png"));
});

/** A draft with a field and an item's photo, saved on the device */
async function savedDraft(page) {
	const all = await open(page, DRAFTS);
	await all.online(false);
	await all.send("POST", `${product(1, true)}/DraftService.draftEdit`, {});
	await all.send("PATCH", product(1, false), { name: "mine" });
	await all.upload(`${part(1, false)}/photo`, photo(5), "image/png");
	await all.send("POST", `${product(1, false)}/DraftService.draftActivate`, {});
	return all;
}

test("the service refuses an item's photo: no draft is left there, and the rest goes on", async ({ page }) => {
	const { vault, network, other, upload, online, kinds } = await savedDraft(page);
	await upload(`${product(2, true)}/image`, photo(6));
	await online(true);
	await network(({ method, url }, pass) => (method === "PUT" && url.includes("Parts")
		? { status: 413, json: { error: { message: "Too big" } } } : pass()));
	expect((await vault.sync()).sent).toBe(1);
	expect(new Set(await kinds())).toEqual(new Set(["update rejected"]));
	expect((await vault.state()).changes.at(-1).message).toBe("Too big");
	expect((await other.get(product(1, true))).body).toMatchObject({ name: "Product 1", HasDraftEntity: false });
});

for (const [step, isStep] of Object.entries({
	photo: ({ method }) => method === "PUT", save: ({ body }) => body.includes("draftActivate"),
	fields: ({ body }) => body.includes("PATCH ")
})) {
	for (const arrives of [true, false]) {
		test(`the connection breaks at the ${step} of a draft, ${arrives ? "after" : "before"} it arrived`, async ({ page }) => {
			const { vault, network, other, online } = await savedDraft(page);
			await online(true);
			const mend = await network(async (request, pass) => {
				if (!isStep(request)) return pass();
				if (arrives) await pass();
				return null;
			});
			await expect(vault.sync()).rejects.toThrow("cannot be reached");
			await mend();
			expect((await vault.sync()).open).toBe(0);
			expect((await other.get(product(1, true))).body).toMatchObject({ name: "mine", HasDraftEntity: false });
			expect(await other.file(`${part(1, true)}/photo`)).toEqual(expected(5, undefined, "image/png"));
		});
	}
}

test("a draft that someone began while the connection was gone is not taken away", async ({ page }) => {
	const { vault, network, other, online } = await savedDraft(page);
	await online(true);
	const mend = await network(({ method }, pass) => (method === "POST" ? null : pass()));
	await expect(vault.sync()).rejects.toThrow("cannot be reached");
	await mend();
	await other.send("POST", `${product(1, true)}/DraftService.draftEdit`, {});
	await other.send("PATCH", product(1, false), { name: "work of another device" });
	expect(await vault.sync()).toMatchObject({ sent: 0 });
	expect((await vault.state()).changes[0]).toMatchObject({ state: "pending", message: expect.stringContaining("draft") });
	expect((await other.get(product(1, false))).body.name).toBe("work of another device");
	await other.send("DELETE", product(1, false));
	expect((await vault.sync()).open).toBe(0);
	expect((await other.get(product(1, true))).body.name).toBe("mine");
});

test("a draft of the server gets its image before it is saved", async ({ page }) => {
	const { vault, send, other, upload, file, online, kinds } = await open(page, DRAFTS);
	await other.send("POST", `${product(1, true)}/DraftService.draftEdit`, {});
	await vault.fetch("Products", { name: "Drafts", filter: "IsActiveEntity eq false", expand: "parts", media });
	await online(false);
	expect(await upload(`${product(1, false)}/image`, photo(1))).toBe(204);
	expect(await upload(`${part(1, false)}/photo`, photo(2), "image/png")).toBe(204);
	expect((await send("POST", `${product(1, false)}/DraftService.draftActivate`, {})).status).toBe(200);
	expect(await kinds()).toEqual(["upload pending", "upload pending", "activate pending"]);
	expect(await file(`${product(1, true)}/image`)).toEqual(expected(1));
	await online(true);
	expect(await vault.sync()).toEqual({ sent: 3, open: 0 });
	expect(await other.file(`${product(1, true)}/image`)).toEqual(expected(1));
	expect(await other.file(`${part(1, true)}/photo`)).toEqual(expected(2, undefined, "image/png"));
});

test("the page's own ways to send a file: XMLHttpRequest and fetch, with and without a type", async ({ page }) => {
	const { vault } = await openVault(page, { service: PICTURES, mode: "local" });
	await vault.fetch("Products", { media: ["image"] });
	const seen = await page.evaluate(async (path) => {
		const xhr = (method, body, type, responseType = "") => new Promise((resolve) => {
			const request = new XMLHttpRequest();
			request.open(method, path);
			request.responseType = responseType;
			if (type) request.setRequestHeader("Content-Type", type);
			request.onload = () => resolve(request);
			request.send(body);
		});
		const bytes = new Uint8Array([0, 200, 255, 10]), found = [];
		const ways = [
			() => xhr("PUT", new File([bytes], "a.png", { type: "image/png" })),
			() => xhr("PUT", bytes.buffer, "image/gif"),
			() => xhr("PUT", bytes.subarray(1), "image/gif"),
			() => fetch(path, { method: "PUT", body: new Blob([bytes], { type: "image/webp" }) })
		];
		for (const way of ways) {
			const { status } = await way();
			const { response } = await xhr("GET", null, null, "blob");
			found.push([status, response.type, [...new Uint8Array(await response.arrayBuffer())].join()]);
		}
		return found;
	}, `${PICTURES}${FIRST}/image`);
	expect(seen).toEqual([[204, "image/png", "0,200,255,10"], [204, "image/gif", "0,200,255,10"], [204, "image/gif", "200,255,10"],
		[204, "image/webp", "0,200,255,10"]]);
});
