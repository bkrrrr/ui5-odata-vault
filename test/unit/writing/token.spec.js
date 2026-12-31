// Services that only take changes with a security token, as SAP Gateway does.
import { expect, test } from "../../counting/page.js";
import { ORDERS, ORDERS_V2, PICTURES, guid, openVault } from "../vault.js";

const TOKEN = "x-csrf-token";

/** @returns {Promise<{ refused: number, calls: number, isExpired: boolean }>} */
async function guard(network) {
	let valid = 0;
	const seen = { refused: 0, calls: 0, isExpired: false };
	await network(async ({ method, headers }, pass) => {
		const token = headers[TOKEN];
		if (method === "GET" || method === "HEAD") {
			const { response } = await pass();
			const isAsked = /fetch/i.test(token ?? "");
			return { response, headers: { ...response.headers(), ...isAsked && { [TOKEN]: `token ${++valid}` } } };
		}
		seen.calls++;
		if (seen.isExpired) valid++;
		seen.isExpired = false;
		if (token === `token ${valid}`) return pass();
		seen.refused++;
		return { status: 403, headers: { [TOKEN]: "Required" }, body: "" };
	});
	return seen;
}

test.beforeEach(async ({ request }) => {
	expect((await request.post("/test/reset")).status()).toBe(204);
});

for (const [service, path, body] of [
	[ORDERS, `Orders(${guid(1, 1)})`, { title: "with a token" }],
	[ORDERS_V2, `Orders(guid'${guid(1, 1)}')`, { title: "with a token" }]
]) {
	test(`${service}: changes are sent with a token`, async ({ page }) => {
		const { vault, network, online, send, other } = await openVault(page, { service });
		await vault.fetch("Orders");
		const seen = await guard(network);
		await online(false);
		await send(service === ORDERS ? "PATCH" : "MERGE", `${service}${path}`, body);
		await online(true);
		expect(await vault.sync()).toEqual({ sent: 1, open: 0 });
		expect(seen.calls - seen.refused).toBe(1);
		const { title } = (await other.get(`${ORDERS}Orders(${guid(1, 1)})`)).body;
		expect(title).toBe("with a token");
	});
}

test("an image is sent with a token", async ({ page }) => {
	const { vault, network, online, upload, other } = await openVault(page, { service: PICTURES });
	await vault.fetch("Products", { media: ["image"] });
	const seen = await guard(network), image = `Products(${guid(3, 1)})/image`;
	await online(false);
	await upload(image, [1, 2]);
	await online(true);
	expect(await vault.sync()).toEqual({ sent: 1, open: 0 });
	expect(seen.calls - seen.refused).toBe(1);
	expect((await other.file(image)).bytes).toBe("0102");
	seen.isExpired = true; // while the file is on its way
	await online(false);
	await upload(image, [3]);
	await online(true);
	expect(await vault.sync()).toEqual({ sent: 1, open: 0 });
	expect((await other.file(image)).bytes).toBe("03");
	expect(seen.refused).toBeGreaterThan(0);
});
