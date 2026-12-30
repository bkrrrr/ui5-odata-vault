// Services that only take changes with a security token, as SAP Gateway does.
import { expect, test } from "@playwright/test";
import { ROOT, ROOT_V2, openVault } from "../vault.js";

const PICTURES = "/odata/v4/pictures/";
const guid = (kind, n) => `${String(kind).padStart(8, "0")}-0000-4000-8000-${String(n).padStart(12, "0")}`;
const TOKEN = "x-csrf-token";

/** @returns {{ refused: number, calls: number }} */
function guard(scope) {
	const { network } = scope, seen = { refused: 0, calls: 0 };
	let valid = 0;
	scope.network = async (input, init) => {
		const token = new Headers(init?.headers).get(TOKEN);
		if (/^(?:GET|HEAD)$/.test(init?.method ?? "GET")) {
			const response = await network(input, init);
			const headers = new Headers(response.headers);
			if (/fetch/i.test(token ?? "")) headers.set(TOKEN, `token ${++valid}`);
			return new Response(init?.method === "HEAD" ? null : response.body, { status: response.status, headers });
		}
		seen.calls++;
		if (token === `token ${valid}`) return network(input, init);
		seen.refused++;
		return new Response("", { status: 403, headers: { [TOKEN]: "Required" } });
	};
	return seen;
}

test.beforeEach(async ({ request }) => {
	expect((await request.post("/test/reset")).status()).toBe(204);
});

for (const [service, path, body] of [
	[ROOT, `Orders(${guid(1, 1)})`, { title: "with a token" }],
	[ROOT_V2, `Orders(guid'${guid(1, 1)}')`, { title: "with a token" }]
]) {
	test(`${service}: changes are sent with a token`, async ({ baseURL }) => {
		const { vault, scope, send } = await openVault({ baseURL, services: [service] });
		await vault.fetch("Orders");
		const seen = guard(scope);
		scope.navigator.onLine = false;
		await send(service === ROOT ? "PATCH" : "MERGE", `${service}${path}`, body);
		scope.navigator.onLine = true;
		expect(await vault.sync()).toEqual({ sent: 1, open: 0 });
		expect(seen.calls - seen.refused).toBe(1);
		const { title } = await (await fetch(`${baseURL}${ROOT}Orders(${guid(1, 1)})`)).json();
		expect(title).toBe("with a token");
	});
}

test("an image is sent with a token", async ({ baseURL }) => {
	const { vault, scope } = await openVault({ baseURL, services: [PICTURES] });
	await vault.fetch("Products", { media: ["image"] });
	const seen = guard(scope), url = `${baseURL}${PICTURES}Products(${guid(3, 1)})/image`;
	scope.navigator.onLine = false;
	await scope.fetch(url, { method: "PUT", body: new Uint8Array([1, 2]), headers: { "Content-Type": "image/webp" } });
	scope.navigator.onLine = true;
	expect(await vault.sync()).toEqual({ sent: 1, open: 0 });
	expect(seen.calls - seen.refused).toBe(1);
	expect([...new Uint8Array(await (await fetch(url)).arrayBuffer())]).toEqual([1, 2]);
});
