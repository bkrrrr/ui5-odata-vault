// OData V2: the vault's answers must be the server's, as for V4 in engine.spec.js.
import { expect, test } from "../counting/page.js";
import { ORDERS_V2, guid, openVault } from "./vault.js";

const enc = encodeURIComponent;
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
	list({ filter: "number eq 1003", format: "json" }), list({ select: "number,items", expand: "items", filter: "number eq 1003" }),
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

test("V2: the engine answers like the server", async ({ page }) => {
	const { vault, online, get, send } = await openVault(page, { service: ORDERS_V2 });
	await vault.fetch("Orders", { expand: "items,customer" });
	await vault.fetch("Customers");
	expect((await vault.state()).sets.filter((s) => !s.with).map((s) => [s.set, s.rows])).toEqual([["Orders", 47], ["Customers", 6]]);
	for (const path of SAME) {
		const name = decodeURIComponent(path), url = `${ORDERS_V2}${path}`;
		await test.step(name, async () => {
			await online(true);
			const there = await get(url);
			for (let next = there.body?.d?.__next; next;) {
				const more = await get(next);
				there.body.d.results.push(...more.body.d.results);
				next = more.body.d.__next;
			}
			await online(false);
			expect.soft(plain(await get(url)), name).toEqual(plain(there));
		});
	}
	const { status, body } = await get(`${ORDERS_V2}Notes`);
	expect([status, body.error.message.value]).toEqual([504, "Not in the offline data: the list Notes"]);
	const wrong = {
		400: ["Orders?$expand=nothing", filter("pickup eq time'10:00'")], 404: ["Nothing(1)"],
		501: ["Nothing", `${ORDER}/$links/items`, "Orders?$count=true", filter("title eq X'00'")]
	};
	for (const [code, paths] of Object.entries(wrong)) {
		for (const path of paths) expect.soft([path, (await get(`${ORDERS_V2}${path}`)).status]).toEqual([path, Number(code)]);
	}
	const NOTHING = `${ORDERS_V2}Orders(guid'${guid(1, 7)}')`; // no title, no customer
	expect(await get(`${NOTHING}/title`)).toEqual({ status: 200, body: { d: { title: null } } });
	expect(await get(`${ORDERS_V2}Orders(guid'${guid(1, 1)}')/customer`)).toEqual({ status: 200, body: { d: null } });
	expect((await send("PUT", `${ORDERS_V2}${ORDER}`, { title: "x" })).status).toBe(501);
});

test("what is not there, without the server", async ({ page }) => {
	const { vault, online, get, sendText } = await openVault(page, { service: ORDERS_V2 });
	await vault.fetch("Orders");
	await online(false);
	expect((await get("Nothing")).status).toBe(501);
	expect((await get("Orders(number=1)")).status).toBe(400);
	expect((await sendText("$batch", "no parts", "multipart/mixed")).body).not.toContain("HTTP/1.1");
});
