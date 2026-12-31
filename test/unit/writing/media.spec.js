// Images and other files (Edm.Stream): loaded with their rows, and answered as the server does.
import { expect, test } from "../../counting/page.js";
import { PICTURES, guid, openVault, stored, watchStore } from "../vault.js";

const [FIRST, SECOND, EMPTY] = [1, 2, 3].map((n) => `Products(${guid(3, n)})`);
const PART = `Parts(${guid(4, 1)})`;
const media = ["image", "parts/photo"];

test.beforeEach(async ({ request }) => {
	expect((await request.post("/test/reset")).status()).toBe(204);
});

/** How many files were loaded */
const files = (sent) => sent.filter((url) => /\/(?:image|photo)$/.test(url)).length;

test("the same files as on the server, byte by byte, also after a restart", async ({ page }) => {
	const first = await openVault(page, { service: PICTURES });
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
	await first.online(false);
	expect(await read(first)).toEqual(server);
	await first.vault.stop();
	const second = await openVault(page, { service: PICTURES });
	await second.online(false);
	expect(await read(second)).toEqual(server);
});

test("rows bring a link to their image, where it was asked for", async ({ page }) => {
	const { vault, get, online, file } = await openVault(page, { service: PICTURES });
	await vault.fetch("Products", { expand: "parts", media });
	const { bytes } = await file(`${FIRST}/image`);
	await online(false);
	const link = `data:image/png;base64,${Buffer.from(bytes, "hex").toString("base64")}`;
	const { body: { value } } = await get("Products?$select=name,image&$orderby=name&$expand=parts($select=photo)");
	expect(value.map((row) => row["image@odata.mediaReadLink"])).toEqual([link, expect.stringMatching(/^data:/), undefined]);
	expect(value[0]["image@odata.mediaContentType"]).toBe("image/png");
	expect(value[0].parts.map((p) => p["photo@odata.mediaReadLink"].slice(0, 22))).toEqual(Array(2).fill("data:image/png;base64,"));
	expect(Object.keys((await get(`${FIRST}?$select=name`)).body).filter((k) => k.startsWith("image"))).toEqual([]);
	expect((await get("Products?$filter=image eq null")).status).toBe(501);
});

test("an image that is not on the device is an error, not empty; online the server is asked", async ({ page }) => {
	const { vault, send, file, online } = await openVault(page, { service: PICTURES });
	await vault.fetch("Products");
	const server = await file(`${FIRST}/image`);
	await online(false);
	expect(await file(`${FIRST}/image`)).toMatchObject({ status: 504 });
	expect((await send("PATCH", FIRST, { name: "changed" })).status).toBe(200);
	await online(true); // the change still waits, so the stored data comes first
	expect(await file(`${FIRST}/image`)).toEqual(server);
	expect((await vault.state()).pending).toBe(1);
});

test("files are loaded again only when their row has changed; others come each time", async ({ page }) => {
	const { vault, sent, file, other, online } = await openVault(page, { service: PICTURES });
	await vault.fetch("Products", { expand: "parts", media });
	expect(files(sent)).toBe(5);
	await vault.update();
	expect(files(sent)).toBe(5 + 2); // the parts have no ETag
	expect(await other.upload(`${SECOND}/image`, Buffer.from("new"))).toBe(204);
	await vault.update();
	expect(files(sent)).toBe(7 + 3);
	await online(false);
	expect(await file(`${SECOND}/image`)).toMatchObject({ type: "image/webp", bytes: Buffer.from("new").toString("hex") });
});

test("the store only gets the files that were loaded, and loses them with their row", async ({ page }) => {
	const { vault, other } = await openVault(page, { service: PICTURES });
	const inStore = async () => (await stored(page)).filter((key) => key.startsWith("media|")).length;
	const written = await watchStore(page, "media|");
	await vault.fetch("Products", { media: ["image"] });
	expect([await written(), await inStore()]).toEqual([3, 3]);
	await vault.update();
	expect(await written()).toBe(0);
	await other.remove(FIRST);
	await vault.update();
	expect(await inStore()).toBe(2);
	await vault.fetch("Products"); // no images any more
	expect(await inStore()).toBe(0);
});

test("a second selection of the same rows leaves the images alone", async ({ page }) => {
	const { vault, file, online } = await openVault(page, { service: PICTURES });
	await vault.fetch("Products", { media: ["image"] });
	await vault.fetch("Products", { name: "one", filter: "name eq 'Product 1'" });
	await online(false);
	expect((await file(`${FIRST}/image`)).status).toBe(200);
	await online(true);
	await vault.fetch("Products", { filter: "name eq 'Product 2'", media: ["image"] });
	await online(false);
	expect((await file(`${FIRST}/image`)).status).toBe(504);
	expect((await file(`${SECOND}/image`)).status).toBe(200);
});

test("a refused file does not stop the rest; a broken connection does", async ({ page }) => {
	const { vault, network, file, online } = await openVault(page, { service: PICTURES });
	const allow = await network(({ url }, pass) => (url.includes(`${FIRST}/image`) ? { status: 403, body: "no" } : pass()));
	await vault.fetch("Products", { media: ["image"] });
	await online(false);
	expect([(await file(`${FIRST}/image`)).status, (await file(`${SECOND}/image`)).status]).toEqual([504, 200]);
	await online(true);
	await allow();
	await network(({ url }, pass) => (url.endsWith("/image") ? null : pass()));
	await expect(vault.fetch("Products", { media: ["image"] })).rejects.toThrow("cannot be reached");
	await online(false);
	expect((await file(`${SECOND}/image`)).status).toBe(200); // what was there stays
});

test("new records have no image; an image in base64 is refused; an image can be removed", async ({ page }) => {
	const { vault, send, file, other, online } = await openVault(page, { service: PICTURES });
	await vault.fetch("Products", { media: ["image"] });
	await online(false);
	const { status, body } = await send("POST", "Products", { name: "new" });
	expect(status).toBe(201);
	expect((await file(`Products(${body.ID})/image`)).status).toBe(204);
	expect((await send("POST", "Products", { name: "x", image: "AAAA" })).status).toBe(501);
	expect((await send("PATCH", FIRST, { image: null })).status).toBe(200);
	expect((await file(`${FIRST}/image`)).status).toBe(204);
	await online(true);
	expect(await vault.sync()).toEqual({ sent: 2, open: 0 });
	expect((await other.file(`${FIRST}/image`)).status).toBe(204);
});

test("what cannot be kept is said at once", async ({ page }) => {
	const { vault } = await openVault(page, { service: PICTURES });
	await expect(vault.fetch("Products", { media: ["name"] })).rejects.toThrow("Products has no image or file \"name\"");
	await expect(vault.fetch("Products", { media: ["parts/photo"] })).rejects.toThrow("parts is not in the $expand");
	const v2 = await openVault(page, { services: ["/odata/v2/pictures/"] });
	await expect(v2.vault.fetch("Products", { media: ["image"] })).rejects.toThrow("media of an OData V2 service");
});

test("XMLHttpRequest gets the file as it asks for it", async ({ page }) => {
	const { vault } = await openVault(page, { service: PICTURES, mode: "local" });
	await vault.fetch("Products", { media: ["image"] });
	const seen = await page.evaluate(async (path) => {
		const get = (responseType) => new Promise((resolve) => {
			const xhr = new XMLHttpRequest();
			xhr.open("GET", path);
			xhr.responseType = responseType;
			xhr.onload = () => resolve(xhr.response);
			xhr.send();
		});
		const blob = await get("blob"), buffer = await get("arraybuffer");
		const sum = (bytes) => bytes.reduce((a, b) => a + b, 0);
		const fromBlob = new Uint8Array(await blob.arrayBuffer()), fromBuffer = new Uint8Array(buffer);
		return [blob.type, blob.size, sum(fromBlob), buffer.byteLength, sum(fromBuffer)];
	}, `${PICTURES}${FIRST}/image`);
	expect(seen).toEqual(["image/png", 257, 32641, 257, 32641]);
});
