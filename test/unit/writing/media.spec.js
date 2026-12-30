// Images and other files (Edm.Stream): loaded with their rows, and answered as the server does.
import { expect, test } from "@playwright/test";
import { memoryStore } from "../core.js";
import { openVault } from "../vault.js";

const PICTURES = "/odata/v4/pictures/";
const guid = (kind, n) => `${String(kind).padStart(8, "0")}-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [FIRST, SECOND, EMPTY] = [1, 2, 3].map((n) => `Products(${guid(3, n)})`);
const PART = `Parts(${guid(4, 1)})`;
const media = ["image", "parts/photo"];

test.beforeEach(async ({ request }) => {
	expect((await request.post("/test/reset")).status()).toBe(204);
});

async function open(baseURL, options) {
	const all = await openVault({ baseURL, services: [PICTURES], ...options });
	const url = (path) => new URL(`${PICTURES}${path}`, baseURL).href;
	/** A file as the app gets it */
	const file = async (path) => {
		const response = await all.scope.fetch(url(path));
		const bytes = Buffer.from(await response.arrayBuffer());
		return { status: response.status, type: response.headers.get("content-type"), bytes: bytes.toString("hex") };
	};
	const send = (method, path, body, headers) => all.send(method, `${PICTURES}${path}`, body, headers);
	const upload = (path, body) => all.scope.network(url(path), { method: "PUT", body,
		headers: { "Content-Type": "image/webp", "If-Match": "*" } });
	const files = () => all.scope.sent.filter((s) => /\/(?:image|photo)$/.test(s)).length;
	return { ...all, file, send, get: (path) => send("GET", path), upload, files,
		online: (there) => { all.scope.navigator.onLine = there; } };
}

test("the same files as on the server, byte by byte, also after a restart", async ({ baseURL }) => {
	const entries = new Map();
	const first = await open(baseURL, { store: memoryStore(entries) });
	await first.vault.fetch("Products", { expand: "parts", media });
	const paths = [`${FIRST}/image`, `${SECOND}/image`, `${EMPTY}/image`, `${PART}/photo`];
	const read = async ({ file }) => {
		const answers = [];
		for (const path of paths) answers.push(await file(path));
		return answers;
	};
	const server = await read(first);
	expect(server.map((f) => [f.status, f.type, f.bytes.length / 2])).toEqual(
		[[200, "image/png", 257], [200, "image/png", 257], [204, null, 0], [200, "image/png", 257]]);
	first.online(false);
	expect(await read(first)).toEqual(server);
	await first.vault.stop();
	const second = await open(baseURL, { store: memoryStore(entries) });
	second.online(false);
	expect(await read(second)).toEqual(server);
});

test("rows bring a link to their image, where it was asked for", async ({ baseURL }) => {
	const { vault, get, online, file } = await open(baseURL);
	await vault.fetch("Products", { expand: "parts", media });
	const { bytes } = await file(`${FIRST}/image`);
	online(false);
	const link = `data:image/png;base64,${Buffer.from(bytes, "hex").toString("base64")}`;
	const { body: { value } } = await get("Products?$select=name,image&$orderby=name&$expand=parts($select=photo)");
	expect(value.map((row) => row["image@odata.mediaReadLink"])).toEqual([link, expect.stringMatching(/^data:/), undefined]);
	expect(value[0]["image@odata.mediaContentType"]).toBe("image/png");
	expect(value[0].parts.map((p) => p["photo@odata.mediaReadLink"].slice(0, 22))).toEqual(Array(2).fill("data:image/png;base64,"));
	expect(Object.keys((await get(`${FIRST}?$select=name`)).body).filter((k) => k.startsWith("image"))).toEqual([]);
	expect((await get("Products?$filter=image eq null")).status).toBe(501);
});

test("an image that is not on the device is an error, not empty; online the server is asked", async ({ baseURL }) => {
	const { vault, send, file, online } = await open(baseURL);
	await vault.fetch("Products");
	const server = await file(`${FIRST}/image`);
	online(false);
	expect(await file(`${FIRST}/image`)).toMatchObject({ status: 504 });
	expect((await send("PATCH", FIRST, { name: "changed" })).status).toBe(200);
	online(true); // the change still waits, so the stored data comes first
	expect(await file(`${FIRST}/image`)).toEqual(server);
	expect(vault.state.pending).toBe(1);
});

test("files are loaded again only when their row has changed; others come each time", async ({ baseURL }) => {
	const { vault, files, file, upload, online } = await open(baseURL);
	await vault.fetch("Products", { expand: "parts", media });
	expect(files()).toBe(5);
	await vault.update();
	expect(files()).toBe(5 + 2); // the parts have no ETag
	expect((await upload(`${SECOND}/image`, Buffer.from("new"))).status).toBe(204);
	await vault.update();
	expect(files()).toBe(7 + 3);
	online(false);
	expect(await file(`${SECOND}/image`)).toMatchObject({ type: "image/webp", bytes: Buffer.from("new").toString("hex") });
});

test("the store only gets the files that were loaded, and loses them with their row", async ({ baseURL }) => {
	const store = memoryStore(), { write } = store, written = [];
	store.write = (puts, deletes) => {
		written.push([puts, deletes].map((list) => list.map((e) => (Array.isArray(e) ? e[0] : e)).filter((k) => k.startsWith("media|")).length));
		return write(puts, deletes);
	};
	const { vault, send } = await open(baseURL, { store });
	const last = () => written.at(-1);
	await vault.fetch("Products", { media: ["image"] });
	expect(last()).toEqual([3, 0]);
	await vault.update();
	expect(last()).toEqual([0, 0]);
	expect((await send("DELETE", FIRST, undefined, { "If-Match": "*" })).status).toBe(204);
	await vault.update();
	expect((await store.all()).filter(([k]) => k.startsWith("media|"))).toHaveLength(2);
	await vault.fetch("Products"); // no images any more
	expect((await store.all()).filter(([k]) => k.startsWith("media|"))).toHaveLength(0);
});

test("a second selection of the same rows leaves the images alone", async ({ baseURL }) => {
	const { vault, file, online } = await open(baseURL);
	await vault.fetch("Products", { media: ["image"] });
	await vault.fetch("Products", { name: "one", filter: "name eq 'Product 1'" });
	online(false);
	expect((await file(`${FIRST}/image`)).status).toBe(200);
	online(true);
	await vault.fetch("Products", { filter: "name eq 'Product 2'", media: ["image"] });
	online(false);
	expect((await file(`${FIRST}/image`)).status).toBe(504);
	expect((await file(`${SECOND}/image`)).status).toBe(200);
});

test("a refused file does not stop the rest; a broken connection does", async ({ baseURL }) => {
	const { vault, scope, file, online } = await open(baseURL);
	const { network } = scope;
	scope.network = async (input, init) => (String(input).includes(`${FIRST}/image`)
		? new Response("no", { status: 403 }) : network(input, init));
	await vault.fetch("Products", { media: ["image"] });
	online(false);
	expect([(await file(`${FIRST}/image`)).status, (await file(`${SECOND}/image`)).status]).toEqual([504, 200]);
	online(true);
	scope.network = (input, init) => (String(input).endsWith("/image") ? Promise.reject(new TypeError("broken")) : network(input, init));
	await expect(vault.fetch("Products", { media: ["image"] })).rejects.toThrow("cannot be reached");
	online(false);
	expect((await file(`${SECOND}/image`)).status).toBe(200); // what was there stays
});

test("new records have no image; an image in base64 is refused; an image can be removed", async ({ baseURL }) => {
	const { vault, scope, send, file, online } = await open(baseURL);
	await vault.fetch("Products", { media: ["image"] });
	online(false);
	const { status, body } = await send("POST", "Products", { name: "new" });
	expect(status).toBe(201);
	expect((await file(`Products(${body.ID})/image`)).status).toBe(204);
	expect((await send("POST", "Products", { name: "x", image: "AAAA" })).status).toBe(501);
	const url = new URL(`${PICTURES}${FIRST}/image`, baseURL).href;
	expect((await send("PATCH", FIRST, { image: null })).status).toBe(200);
	expect((await file(`${FIRST}/image`)).status).toBe(204);
	online(true);
	expect(await vault.sync()).toEqual({ sent: 2, open: 0 });
	expect((await scope.network(url)).status).toBe(204);
});

test("what cannot be kept is said at once", async ({ baseURL }) => {
	const { vault } = await open(baseURL);
	await expect(vault.fetch("Products", { media: ["name"] })).rejects.toThrow("Products has no image or file \"name\"");
	await expect(vault.fetch("Products", { media: ["parts/photo"] })).rejects.toThrow("parts is not in the $expand");
	const v2 = await openVault({ baseURL, services: ["/odata/v2/pictures/"] });
	await expect(v2.vault.fetch("Products", { media: ["image"] })).rejects.toThrow("media of an OData V2 service");
});

test("XMLHttpRequest gets the file as it asks for it", async ({ page, baseURL }) => {
	await page.goto("/app/index.html");
	const seen = await page.evaluate(async (path) => {
		const { Vault, memoryStore: memory } = await new Promise((resolve) => { window.sap.ui.require(["ui5/odata/vault/core"], resolve); });
		const models = await new Promise((resolve, reject) => {
			window.sap.ui.require(["ui5/odata/vault/models"], resolve, reject);
		});
		const vault = await Vault.start({ services: ["/odata/v4/pictures/"], store: memory(), models, mode: "local", automatic: false });
		await vault.fetch("Products", { media: ["image"] });
		const get = (responseType) => new Promise((resolve) => {
			const xhr = new XMLHttpRequest();
			xhr.open("GET", path);
			xhr.responseType = responseType;
			xhr.onload = () => resolve(xhr.response);
			xhr.send();
		});
		const blob = await get("blob"), buffer = await get("arraybuffer");
		const sum = (bytes) => bytes.reduce((a, b) => a + b, 0);
		await vault.stop();
		const fromBlob = new Uint8Array(await blob.arrayBuffer()), fromBuffer = new Uint8Array(buffer);
		return [blob.type, blob.size, sum(fromBlob), buffer.byteLength, sum(fromBuffer)];
	}, `${baseURL}${PICTURES}${FIRST}/image`);
	expect(seen).toEqual(["image/png", 257, 32641, 257, 32641]);
});
