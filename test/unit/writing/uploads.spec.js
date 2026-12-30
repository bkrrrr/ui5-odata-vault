// Images and files that are uploaded while offline: shown at once, sent as they are, and saved with their draft.
import { expect, test } from "@playwright/test";
import { memoryStore } from "../core.js";
import { openVault } from "../vault.js";

const PICTURES = "/odata/v4/pictures/", DRAFTS = "/odata/v4/drafts/";
const guid = (kind, n) => `${String(kind).padStart(8, "0")}-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [FIRST, SECOND] = [1, 2].map((n) => `Products(${guid(3, n)})`);
const PART = `Parts(${guid(4, 1)})`;
const product = (n, active) => `Products(ID=${guid(3, n)},IsActiveEntity=${active})`;
const part = (n, active) => `Parts(ID=${guid(4, n)},IsActiveEntity=${active})`;
const media = ["image", "parts/photo"];
/** Every byte there is, and more than CAP takes as JSON */
const photo = (first, size = 200_000) => Uint8Array.from({ length: size }, (_, i) => (i ? i % 256 : first));
const file = (first, size, type = "image/webp") => ({ status: 200, type, bytes: Buffer.from(photo(first, size)).toString("hex") });
const NONE = { status: 204, type: null, bytes: "" };

test.beforeEach(async ({ request }) => {
	expect((await request.post("/test/reset")).status()).toBe(204);
});

async function open(baseURL, service = PICTURES, options = {}) {
	const all = await openVault({ baseURL, services: [service], ...options });
	const { scope, vault } = all;
	const url = (path) => new URL(`${service}${path}`, baseURL).href;
	const read = (get) => async (path) => {
		const response = await get(url(path));
		return { status: response.status, type: response.headers.get("content-type"),
			bytes: Buffer.from(await response.arrayBuffer()).toString("hex") };
	};
	const put = (send) => async (path, body, type = "image/webp") => (await send(url(path),
		{ method: "PUT", body, headers: { "Content-Type": type, "If-Match": "*" } })).status;
	const send = (method, path, body, headers) => all.send(method, `${service}${path}`, body, headers);
	/** What someone else does on the server */
	const server = async (method, path, body) => {
		const response = await fetch(url(path), { method, body: body && JSON.stringify(body),
			headers: { "Content-Type": "application/json", "If-Match": "*" } });
		expect(response.ok, `${method} ${path}`).toBe(true);
		return method === "GET" ? response.json() : null;
	};
	await vault.fetch("Products", { expand: "parts", media });
	return { ...all, send, server, local: read((u) => scope.fetch(u)), remote: read(fetch),
		upload: put((...a) => scope.fetch(...a)),
		uploadThere: put(fetch), remove: async (path) => (await scope.fetch(url(path), { method: "DELETE" })).status,
		kinds: () => vault.state.changes.map((c) => `${c.kind} ${c.state}`),
		online: (there) => { scope.navigator.onLine = there; } };
}

test("an uploaded image is there at once, survives a restart, and arrives byte by byte", async ({ baseURL }) => {
	const store = new Map();
	const first = await open(baseURL, PICTURES, { store: memoryStore(store) });
	first.online(false);
	expect(await first.upload(`${FIRST}/image`, photo(1))).toBe(204);
	expect(await first.upload(`${PART}/photo`, photo(2), "image/png")).toBe(204);
	expect(await first.remove(`${SECOND}/image`)).toBe(204);
	await first.vault.stop();

	const next = await openVault({ baseURL, services: [PICTURES], store: memoryStore(store) });
	next.scope.navigator.onLine = false;
	const { body } = await next.send("GET", `${PICTURES}${FIRST}?$expand=parts`);
	expect(body.imageType).toBe("image/webp");
	expect(body["image@odata.mediaReadLink"]).toBe(`data:image/webp;base64,${Buffer.from(photo(1)).toString("base64")}`);
	expect(body).not.toHaveProperty("image");
	expect(next.vault.state.changes.map(({ kind, title, fields: [f] }) => [kind, title, f.mine])).toEqual([
		["upload", "Product 1", "image/webp, 196 KB"], ["upload", expect.any(String), "image/png, 196 KB"], ["upload", "Product 2", null]]);
	next.scope.navigator.onLine = true;
	expect(await next.vault.sync()).toEqual({ sent: 3, open: 0 });
	expect(await first.remote(`${FIRST}/image`)).toEqual(file(1));
	expect(await first.remote(`${PART}/photo`)).toEqual(file(2, undefined, "image/png"));
	expect(await first.remote(`${SECOND}/image`)).toMatchObject(NONE);
	expect((await first.server("GET", FIRST)).imageType).toBe("image/webp");
});

test("the last upload counts; other changes of the row go first and make no conflict", async ({ baseURL }) => {
	const { vault, upload, send, online, remote, server, local, kinds } = await open(baseURL);
	online(false);
	await upload(`${FIRST}/image`, photo(1));
	await upload(`${FIRST}/image`, photo(2));
	expect((await send("PATCH", FIRST, { name: "changed" })).status).toBe(200);
	expect(kinds()).toEqual(["upload pending", "update pending"]);
	online(true);
	expect(await vault.sync()).toEqual({ sent: 2, open: 0 });
	expect(await remote(`${FIRST}/image`)).toEqual(file(2));
	expect(await server("GET", FIRST)).toMatchObject({ name: "changed", imageType: "image/webp" });
	online(false);
	expect(await local(`${FIRST}/image`)).toEqual(file(2));
	// the version after it is known: the next change is no conflict
	await send("PATCH", FIRST, { name: "again" });
	online(true);
	expect(await vault.sync()).toEqual({ sent: 1, open: 0 });
});

test("a file that is removed with the row's fields is not uploaded any more", async ({ baseURL }) => {
	const { vault, upload, send, online, remote, local, kinds } = await open(baseURL);
	online(false);
	await upload(`${FIRST}/image`, photo(1));
	await send("PATCH", FIRST, { image: null });
	expect(kinds()).toEqual(["update pending"]);
	expect(await local(`${FIRST}/image`)).toMatchObject(NONE);
	online(true);
	expect(await vault.sync()).toEqual({ sent: 1, open: 0 });
	expect(await remote(`${FIRST}/image`)).toMatchObject(NONE);
});

test("a new record's image follows it; a deleted record takes its upload along", async ({ baseURL }) => {
	const { vault, upload, send, online, remote } = await open(baseURL);
	online(false);
	const { body: { ID } } = await send("POST", "Products", { name: "new" });
	expect(await upload(`Products(${ID})/image`, photo(3))).toBe(204);
	await upload(`${SECOND}/image`, photo(4));
	expect((await send("DELETE", SECOND)).status).toBe(204);
	expect(await upload(`${SECOND}/image`, photo(4))).toBe(404);
	expect(vault.state.pending).toBe(3);
	online(true);
	expect(await vault.sync()).toEqual({ sent: 3, open: 0 });
	expect(await remote(`Products(${ID})/image`)).toEqual(file(3));
	expect((await remote(`${SECOND}/image`)).status).toBe(404);
});

for (const choice of ["mine", "server"]) {
	test(`changed on the server too: a conflict, solved with ${choice}`, async ({ baseURL }) => {
		const { vault, upload, uploadThere, online, remote, local, send } = await open(baseURL);
		online(false);
		await upload(`${FIRST}/image`, photo(1));
		await send("PATCH", SECOND, { name: "goes on" });
		expect(await uploadThere(`${FIRST}/image`, photo(9))).toBe(204);
		online(true);
		expect(await vault.sync()).toEqual({ sent: 1, open: 1 });
		expect(vault.state.changes[0]).toMatchObject({ kind: "upload", state: "conflict", deleted: false });
		await vault.resolve(vault.state.changes[0].id, choice);
		expect((await vault.sync()).open).toBe(0);
		const wanted = file(choice === "mine" ? 1 : 9);
		expect(await remote(`${FIRST}/image`)).toEqual(wanted);
		online(false);
		expect(await local(`${FIRST}/image`)).toEqual(wanted);
	});
}

test("dropping an upload keeps the new items of its record", async ({ baseURL }) => {
	const { vault, upload, uploadThere, online, send, kinds } = await open(baseURL);
	online(false);
	await upload(`${FIRST}/image`, photo(1));
	await uploadThere(`${FIRST}/image`, photo(9));
	online(true);
	await vault.sync();
	online(false);
	expect((await send("POST", `${FIRST}/parts`, {})).status).toBe(201);
	await vault.resolve(vault.state.changes[0].id, "server");
	expect(kinds()).toEqual(["create pending"]);
});

test("the record was deleted on the server: only dropping the upload is possible", async ({ baseURL }) => {
	const { vault, upload, online, server } = await open(baseURL);
	online(false);
	await upload(`${SECOND}/image`, photo(1));
	await server("DELETE", SECOND);
	online(true);
	await vault.sync();
	const [{ id, state, deleted }] = vault.state.changes;
	expect([state, deleted]).toEqual(["conflict", true]);
	await expect(vault.resolve(id, "mine")).rejects.toThrow("deleted on the server");
	await vault.resolve(id, "server");
	expect(vault.state.pending).toBe(0);
});

for (const arrives of [true, false]) {
	test(`the answer gets lost, the image ${arrives ? "had arrived" : "had not"}: it is there once, without a conflict`, async ({ baseURL }) => {
		const { vault, scope, upload, online, remote, send } = await open(baseURL);
		online(false);
		await upload(`${FIRST}/image`, photo(1));
		online(true);
		const { network } = scope, puts = [];
		scope.network = async (input, init) => {
			if (init?.method !== "PUT") return network(input, init);
			puts.push(input);
			if (puts.length > 1) return network(input, init);
			if (arrives) await network(input, init);
			throw new TypeError("broken");
		};
		await expect(vault.sync()).rejects.toThrow("cannot be reached");
		online(false);
		expect(await upload(`${FIRST}/image`, photo(2))).toBe(409); // it may be there already
		expect((await send("PATCH", FIRST, { name: "x" })).status).toBe(409);
		online(true);
		expect(await vault.sync()).toEqual({ sent: 1, open: 0 });
		expect(puts).toHaveLength(arrives ? 1 : 2);
		expect(await remote(`${FIRST}/image`)).toEqual(file(1));
	});
}

test("a refused upload says why and lets the others go", async ({ baseURL }) => {
	const { vault, scope, upload, online, remote } = await open(baseURL);
	online(false);
	await upload(`${FIRST}/image`, photo(1));
	await upload(`${SECOND}/image`, photo(2));
	online(true);
	const { network } = scope;
	scope.network = (input, init) => (init?.method === "PUT" && String(input).includes(FIRST)
		? Promise.resolve(Response.json({ error: { message: "Too big" } }, { status: 413 })) : network(input, init));
	expect(await vault.sync()).toEqual({ sent: 1, open: 1 });
	expect(vault.state.changes[0]).toMatchObject({ state: "rejected", message: "Too big" });
	expect(await remote(`${SECOND}/image`)).toEqual(file(2));
});

test("a waiting photo is written to the store once", async ({ baseURL }) => {
	const store = memoryStore(), { write } = store, written = [];
	store.write = (puts, deletes) => {
		written.push(puts.filter(([, value]) => value.kind === "upload").length);
		return write(puts, deletes);
	};
	const { upload, send, online } = await open(baseURL, PICTURES, { store });
	online(false);
	written.length = 0;
	await upload(`${FIRST}/image`, photo(1));
	await send("PATCH", SECOND, { name: "other" });
	expect(written).toEqual([1, 0]);
});

// ---------- drafts ----------

test("Edit takes the images along; a draft's image is only the draft's until it is saved", async ({ baseURL }) => {
	const { vault, send, upload, local, remote, online, kinds } = await open(baseURL, DRAFTS);
	online(false);
	const before = await local(`${product(1, true)}/image`);
	expect((await send("POST", `${product(1, true)}/DraftService.draftEdit`, {})).status).toBe(201);
	expect(await local(`${product(1, false)}/image`)).toEqual(before);
	expect(await upload(`${product(1, false)}/image`, photo(1))).toBe(204);
	expect(await upload(`${product(1, true)}/image`, photo(1))).toBe(409);
	expect(await local(`${product(1, true)}/image`)).toEqual(before);
	expect(vault.state).toMatchObject({ pending: 0, drafts: 1 });
	expect((await send("POST", `${product(1, false)}/DraftService.draftActivate`, {})).status).toBe(200);
	expect(await local(`${product(1, true)}/image`)).toEqual(file(1));
	expect(kinds()).toEqual(["update pending"]);
	online(true);
	expect(await vault.sync()).toEqual({ sent: 1, open: 0 });
	expect(await remote(`${product(1, true)}/image`)).toEqual(file(1));
});

test("a draft with a photo of an item, a removed image and a field: all of it arrives", async ({ baseURL }) => {
	const { vault, send, upload, remove, local, remote, server, online } = await open(baseURL, DRAFTS);
	const other = await remote(`${part(2, true)}/photo`);
	online(false);
	await send("POST", `${product(1, true)}/DraftService.draftEdit`, {});
	await send("PATCH", product(1, false), { name: "edited" });
	await remove(`${product(1, false)}/image`);
	await upload(`${part(1, false)}/photo`, photo(5), "image/png");
	await send("POST", `${product(1, false)}/DraftService.draftActivate`, {});
	const check = async (get) => {
		expect(await get(`${product(1, true)}/image`)).toMatchObject(NONE);
		expect(await get(`${part(1, true)}/photo`)).toEqual(file(5, undefined, "image/png"));
		expect(await get(`${part(2, true)}/photo`)).toEqual(other);
	};
	await check(local);
	online(true);
	expect((await vault.sync()).open).toBe(0);
	await check(remote);
	expect((await server("GET", product(1, true))).name).toBe("edited");
	online(false);
	await check(local);
});

test("a new draft with images is one new record", async ({ baseURL }) => {
	const { vault, send, upload, remote, online } = await open(baseURL, DRAFTS);
	online(false);
	const { body: { ID } } = await send("POST", "Products", { name: "new" });
	const key = (active) => `Products(ID=${ID},IsActiveEntity=${active})`;
	const { body: item } = await send("POST", `${key(false)}/parts`, {});
	await upload(`${key(false)}/image`, photo(1));
	await upload(`Parts(ID=${item.ID},IsActiveEntity=false)/photo`, photo(2), "image/png");
	expect((await send("POST", `${key(false)}/DraftService.draftActivate`, {})).status).toBe(201);
	online(true);
	expect((await vault.sync()).open).toBe(0);
	expect(await remote(`${key(true)}/image`)).toEqual(file(1));
	expect(await remote(`Parts(ID=${item.ID},IsActiveEntity=true)/photo`)).toEqual(file(2, undefined, "image/png"));
});

/** A draft with a field and an item's photo, saved on the device */
async function savedDraft(baseURL) {
	const all = await open(baseURL, DRAFTS);
	all.online(false);
	await all.send("POST", `${product(1, true)}/DraftService.draftEdit`, {});
	await all.send("PATCH", product(1, false), { name: "mine" });
	await all.upload(`${part(1, false)}/photo`, photo(5), "image/png");
	await all.send("POST", `${product(1, false)}/DraftService.draftActivate`, {});
	return all;
}

test("the service refuses an item's photo: no draft is left there, and the rest goes on", async ({ baseURL }) => {
	const { vault, scope, server, upload, online, kinds } = await savedDraft(baseURL);
	await upload(`${product(2, true)}/image`, photo(6));
	online(true);
	const { network } = scope;
	scope.network = (input, init) => (init?.method === "PUT" && String(input).includes("Parts")
		? Promise.resolve(Response.json({ error: { message: "Too big" } }, { status: 413 })) : network(input, init));
	expect((await vault.sync()).sent).toBe(1);
	expect(new Set(kinds())).toEqual(new Set(["update rejected"]));
	expect(vault.state.changes.at(-1).message).toBe("Too big");
	expect(await server("GET", product(1, true))).toMatchObject({ name: "Product 1", HasDraftEntity: false });
});

for (const [step, isStep] of Object.entries({
	photo: ({ method }) => method === "PUT", save: ({ body }) => String(body).includes("draftActivate"),
	fields: ({ body }) => String(body).includes("PATCH ")
})) {
	for (const arrives of [true, false]) {
		test(`the connection breaks at the ${step} of a draft, ${arrives ? "after" : "before"} it arrived`, async ({ baseURL }) => {
			const { vault, scope, server, remote, online } = await savedDraft(baseURL);
			online(true);
			const { network } = scope;
			scope.network = async (input, init) => {
				if (!isStep(init ?? {})) return network(input, init);
				if (arrives) await (await network(input, init)).text();
				throw new TypeError("broken");
			};
			await expect(vault.sync()).rejects.toThrow("cannot be reached");
			scope.network = network;
			expect((await vault.sync()).open).toBe(0);
			expect(await server("GET", product(1, true))).toMatchObject({ name: "mine", HasDraftEntity: false });
			expect(await remote(`${part(1, true)}/photo`)).toEqual(file(5, undefined, "image/png"));
		});
	}
}

test("a draft that someone began while the connection was gone is not taken away", async ({ baseURL }) => {
	const { vault, scope, server, online } = await savedDraft(baseURL);
	online(true);
	const { network } = scope;
	scope.network = async (input, init) => {
		if (init?.method === "POST") throw new TypeError("broken");
		return network(input, init);
	};
	await expect(vault.sync()).rejects.toThrow("cannot be reached");
	scope.network = network;
	await server("POST", `${product(1, true)}/DraftService.draftEdit`, {});
	await server("PATCH", product(1, false), { name: "work of another device" });
	expect(await vault.sync()).toMatchObject({ sent: 0 });
	expect(vault.state.changes[0]).toMatchObject({ state: "pending", message: expect.stringContaining("draft") });
	expect((await server("GET", product(1, false))).name).toBe("work of another device");
	await server("DELETE", product(1, false));
	expect((await vault.sync()).open).toBe(0);
	expect((await server("GET", product(1, true))).name).toBe("mine");
});

test("a draft of the server gets its image before it is saved", async ({ baseURL }) => {
	const { vault, send, server, upload, local, remote, online, kinds } = await open(baseURL, DRAFTS);
	await server("POST", `${product(1, true)}/DraftService.draftEdit`, {});
	await vault.fetch("Products", { name: "Drafts", filter: "IsActiveEntity eq false", expand: "parts", media });
	online(false);
	expect(await upload(`${product(1, false)}/image`, photo(1))).toBe(204);
	expect(await upload(`${part(1, false)}/photo`, photo(2), "image/png")).toBe(204);
	expect((await send("POST", `${product(1, false)}/DraftService.draftActivate`, {})).status).toBe(200);
	expect(kinds()).toEqual(["upload pending", "upload pending", "activate pending"]);
	expect(await local(`${product(1, true)}/image`)).toEqual(file(1));
	online(true);
	expect(await vault.sync()).toEqual({ sent: 3, open: 0 });
	expect(await remote(`${product(1, true)}/image`)).toEqual(file(1));
	expect(await remote(`${part(1, true)}/photo`)).toEqual(file(2, undefined, "image/png"));
});

test("the page's own ways to send a file: XMLHttpRequest and fetch, with and without a type", async ({ page, baseURL }) => {
	await page.goto("/app/index.html");
	const seen = await page.evaluate(async (path) => {
		const { Vault, memoryStore: memory } = await new Promise((resolve) => { window.sap.ui.require(["ui5/odata/vault/core"], resolve); });
		const models = await new Promise((resolve, reject) => {
			window.sap.ui.require(["ui5/odata/vault/models"], resolve, reject);
		});
		const vault = await Vault.start({ services: ["/odata/v4/pictures/"], store: memory(), models, mode: "local", automatic: false });
		await vault.fetch("Products", { media: ["image"] });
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
		await vault.stop();
		return found;
	}, `${baseURL}${PICTURES}${FIRST}/image`);
	expect(seen).toEqual([[204, "image/png", "0,200,255,10"], [204, "image/gif", "0,200,255,10"], [204, "image/gif", "200,255,10"],
		[204, "image/webp", "0,200,255,10"]]);
});
