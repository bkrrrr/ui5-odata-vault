// OData V2: the vault's answers must be the server's, as for V4 in engine.spec.js.
import { expect, test } from "@playwright/test";
import { ROOT_V2, openVault } from "./vault.js";

const enc = encodeURIComponent;
const guid = (kind, n) => `${String(kind).padStart(8, "0")}-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORDER = `Orders(guid'${guid(1, 4)}')`;
const list = (options) => `Orders?${Object.entries(options).map(([k, v]) => `$${k}=${enc(v)}`).join("&")}`;
const filter = (text) => list({ filter: text, orderby: "number", select: "number" });

const SAME = [
	...[
		"status eq 'O'", "title eq null", "title ne 'Desk'", "title eq 'O''Neill board'", "number gt 1010 and number le 1020",
		"total gt 9M", "total eq 17.5M", "total lt -5.5M", "weight ge 2.5d", "serial eq 9007199254740993L", "urgent eq true",
		"modifiedAt gt datetimeoffset'2026-06-20T10:00:00Z'", "pickup lt time'PT10H00M00S'", `ID eq guid'${guid(1, 4)}'`,
		"substringof('esk',title)", "substringof('esk',title) eq true", "not substringof('esk',title)", "startswith(title,'Desk')",
		"endswith(title,'chair')", "substringof('desk',tolower(title))", "(status eq 'O' or status eq 'A') and number lt 1010",
		"customer/city eq 'Berlin'", "dueOn ge datetime'2026-06-15T00:00:00'"
	].map(filter),
	list({ orderby: "number", top: 5, skip: 10, inlinecount: "allpages" }), list({ orderby: "total desc,number", top: 8 }),
	list({ expand: "customer,items", orderby: "number", top: 6 }),
	list({ expand: "customer", select: "ID,number,customer/ID,customer/name", orderby: "number", top: 6 }),
	list({ orderby: "number", top: 3 }),
	ORDER, `${ORDER}?$expand=customer`, `${ORDER}/items?$orderby=position`, `${ORDER}/customer`, `${ORDER}/title`,
	"Orders/$count", `Orders/$count?$filter=${enc("status eq 'O'")}`, "Customers(2)", `Orders(guid'${guid(9, 9)}')`
];

// CAP sends the ETag's field modifiedAt along with every $select, and leaves out __metadata.id, which SAP Gateway sends
const SKIPPED = new Set(["__next", "modifiedAt", "id"]);
/** The addresses' words may differ (encoding), not where they lead */
function strip(value) {
	if (Array.isArray(value)) return value.map(strip);
	if (!value || typeof value !== "object") return value;
	return Object.fromEntries(Object.keys(value).filter((k) => !SKIPPED.has(k) && !value[k]?.__deferred).sort()
		.map((k) => [k, k === "uri" ? decodeURIComponent(value[k]) : strip(value[k])]));
}
const plain = ({ status, body }) => ({ status, body: status >= 400 ? null : strip(body) });

test("V2: the engine answers like the server", async ({ baseURL }) => {
	const { vault, scope, get } = await openVault({ baseURL, services: [ROOT_V2] });
	await vault.fetch("Orders", { expand: "items,customer" });
	await vault.fetch("Customers");
	expect(vault.state.sets.filter((s) => !s.with).map((s) => [s.set, s.rows])).toEqual([["Orders", 47], ["Customers", 6]]);
	for (const path of SAME) {
		const name = decodeURIComponent(path), url = `${ROOT_V2}${path}`;
		await test.step(name, async () => {
			scope.navigator.onLine = true;
			const online = await get(url);
			for (let next = online.body?.d?.__next; next;) {
				const page = await get(next);
				online.body.d.results.push(...page.body.d.results);
				next = page.body.d.__next;
			}
			scope.navigator.onLine = false;
			expect.soft(plain(await get(url)), name).toEqual(plain(online));
		});
	}
	const { status, body } = await get(`${ROOT_V2}Notes`);
	expect([status, body.error.message.value]).toEqual([504, "Not in the offline data: the list Notes"]);
	expect((await get(`${ROOT_V2}${ORDER}/$links/items`)).status).toBe(501);
});
