// The local engine must answer like the server: each request goes to both, and the rows must be the same.
import { expect, test } from "../counting/page.js";
import { guid, openVault } from "./vault.js";

const enc = encodeURIComponent;
const ORDER = guid(1, 4); // with items and a customer
const list = (options) => `Orders?${Object.entries(options).map(([k, v]) => `$${k}=${enc(v)}`).join("&")}`;
const filter = (text) => list({ filter: text, orderby: "number", select: "number" });

const FILTERS = [
	// comparisons, by type
	"status eq 'O'", "status ne 'O'", "title eq null", "title ne null", "title ne 'Desk'", "title eq 'O''Neill board'",
	"number gt 1010 and number le 1020", "total gt 9", "total lt -5.5", "total eq 17.5", "weight ge 2.5",
	"serial eq 9007199254740993", "serial gt 9007199254740993", "urgent eq true", "urgent ne true", "urgent eq null",
	"dueOn ge 2026-06-15", "pickup lt 10:00:00", "modifiedAt gt 2026-06-20T10:00:00Z",
	"modifiedAt eq 2026-06-05T10:00:00.423Z", `ID eq ${ORDER}`, "customer_ID in (1,3)", "status in ('O','X')",
	// together
	"status eq 'O' or status eq 'A' and number lt 1010", "(status eq 'O' or status eq 'A') and number lt 1010",
	"not (status eq 'O')", "not (title eq 'Desk')", "not (title ne 'Desk')", "not (title eq null)",
	"title eq 'Desk' or not (title eq 'Desk')", "not (customer/city eq 'Berlin')", "not (title in ('Desk'))",
	"not contains(title,'esk')", "not (dueOn gt 2026-06-15)",
	// text
	"contains(title,'esk')", "startswith(title,'Desk')", "endswith(title,'chair')", "contains(tolower(title),'desk')",
	"contains(title,'%')", "contains(title,'/')", "contains(title,'&')", "tolower(title) eq 'desk'",
	"toupper(status) eq 'O'", "length(title) gt 8", "indexof(title,'e') eq 1", "substring(title,1,3) eq 'esk'",
	"concat(status,title) eq 'ODesk'", "contains(title,'Ü')", "trim(title) eq 'Desk'", "substring(title,1) eq 'esk'",
	// dates
	"year(dueOn) eq 2026", "month(dueOn) eq 4", "day(modifiedAt) eq 5", "date(modifiedAt) eq 2026-06-05",
	// other sets
	"customer/city eq 'Berlin'", "customer/city eq null", "customer/name gt 'Customer C'", "items/any()",
	"items/any(i:i/quantity gt 5)", "items/any(i:i/product eq 'Part 1' and i/quantity gt 2)",
	"items/all(i:i/quantity lt 5)", "not items/any(i:i/quantity gt 5)",
	// both sides
	"'O' eq status", "customer_ID eq number", "weight gt 1e2", "status in (null,'O')", "total lt 1e30", "1 eq 1", "2 in (1,2)"
];

const SAME = [
	...FILTERS.map(filter),
	// order and pages
	list({ orderby: "number desc" }), list({ orderby: "total,number" }), list({ orderby: "total desc,number desc" }),
	list({ orderby: "status,number desc" }), list({ orderby: "dueOn desc,number" }),
	list({ orderby: "customer/name desc,number" }),
	list({ orderby: "number", top: 5, skip: 10, count: true }), list({ orderby: "number", skip: 45 }),
	list({ orderby: "number", top: 0, count: true }), list({ top: 7 }),
	list({ filter: "status eq 'X'", count: true, top: 3 }), "Orders?sap-client=100&$top=1",
	// fields and other sets
	list({ select: "number,title", top: 3 }), list({ expand: "customer", orderby: "number", top: 5 }),
	list({ expand: "customer($select=name),items($select=product,quantity;$orderby=position desc)", select: "number",
		orderby: "number", top: 8 }),
	list({ expand: "items($filter=quantity gt 3;$orderby=position)", select: "number", orderby: "number", top: 12 }),
	list({ expand: "items($orderby=position;$top=1;$skip=1)", select: "number", orderby: "number", top: 8 }),
	list({ expand: "items($filter=product eq 'Part 1,2;3';$orderby=position)", select: "number", orderby: "number", top: 3 }),
	list({ expand: "items($count=true;$orderby=position)", select: "number", orderby: "number", top: 5 }),
	// one entity, and from there
	`Orders(${ORDER})`, `Orders(ID=${ORDER})?$select=number&$expand=customer`, `Orders(${ORDER})/items?$orderby=position`,
	`Orders(${ORDER})/items?$filter=${enc("position gt 10")}&$count=true&$orderby=position`,
	`Orders(${ORDER})/items(${guid(2, 30)})`, `Orders(${ORDER})/items/$count`, `Orders(${ORDER})/customer`, `Orders(${ORDER})/title`, `Orders(${guid(1, 1)})/customer/name`, `Orders(${ORDER})/customer/name`,
	"Orders/$count", `Orders/$count?$filter=${enc("status eq 'O'")}`,
	`Orders(${guid(1, 1)})/customer`, `Orders(${guid(9, 9)})`, `Items(${guid(2, 30)})`
];

// CAP sends the ETag's field modifiedAt along with every $select; the ETag itself is compared
const SKIPPED = new Set(["@odata.context", "@odata.nextLink", "modifiedAt"]);
function strip(value) {
	if (Array.isArray(value)) return value.map(strip);
	if (!value || typeof value !== "object") return value;
	return Object.fromEntries(Object.keys(value).filter((k) => !SKIPPED.has(k)).sort()
		.map((k) => [k, k.endsWith("@odata.count") ? Number(value[k]) : strip(value[k])]));
}
/** What the app sees; the context's exact words and the text of an error may differ */
const plain = ({ status, body }) => ({ status, body: status >= 400 ? null : strip(body) });

test("the engine answers like the server", async ({ page }) => {
	const { vault, online, sent, get } = await openVault(page);
	await vault.fetch("Orders", { expand: "items,customer" });
	await vault.fetch("Customers");
	expect((await vault.state()).sets.filter((s) => !s.with).map((s) => [s.set, s.rows])).toEqual([["Orders", 47], ["Customers", 6]]);
	for (const path of SAME) {
		const name = decodeURIComponent(path);
		await test.step(name, async () => {
			await online(true);
			const there = await get(path);
			// the server gives 20 rows at most; the engine has no such limit
			for (let next = there.body?.["@odata.nextLink"]; next;) {
				const more = await get(next);
				there.body.value.push(...more.body.value);
				next = more.body["@odata.nextLink"];
			}
			await online(false);
			const { length } = sent;
			expect.soft(plain(await get(path)), name).toEqual(plain(there));
			expect(sent).toHaveLength(length);
		});
	}
});

test("text is sorted by its characters, as in ABAP; CAP ignores the case for a browser's language", async ({ page }) => {
	const { vault, online, get } = await openVault(page);
	await vault.fetch("Orders");
	const titles = async () => (await get(list({ orderby: "title,number", filter: "title ne null" }))).body.value.map((o) => o.title);
	const there = await titles();
	await online(false);
	const here = await titles();
	expect(here).toEqual([...here].sort());
	expect(here.slice(0, there.length)).not.toEqual(there);
});

test("what it cannot do or does not have is an error, not an empty or wrong answer", async ({ page }) => {
	const { vault, online, get } = await openVault(page);
	await vault.fetch("Orders", { filter: "status eq 'O'", expand: "customer" });
	await online(false);
	const message = async (path) => {
		const { status, body } = await get(path);
		return `${status} ${body.error?.message}`;
	};
	const NOT_STORED = "504 Not in the offline data:";
	const IMPOSSIBLE = "501 Not possible with offline data:";
	expect(await message("Notes")).toBe(`${NOT_STORED} the list Notes`);
	expect(await message("Customers")).toBe(`${NOT_STORED} the list Customers`); // only some, through $expand
	expect(await message(`Orders(${guid(1, 2)})`)).toContain(`${NOT_STORED} Orders(`);
	expect(await message("Orders?$expand=items")).toBe(`${NOT_STORED} Orders/items. Fetch Orders with $expand=items`);
	expect(await message(filter("items/any(i:i/quantity gt 5)"))).toContain(`${NOT_STORED} Orders/items`);
	expect(await message("Orders?$apply=groupby((status))")).toBe(`${IMPOSSIBLE} $apply`);
	expect(await message(filter("number add 1 eq 5"))).toContain(IMPOSSIBLE);
	expect(await message(filter("geo.distance(title,title) lt 5"))).toContain(`${IMPOSSIBLE} the function geo.distance`);
	expect(await message(filter("nothing eq 5"))).toBe("400 Orders has no property \"nothing\"");
	expect((await get("Orders?$expand=customer")).status).toBe(200);
	const wrong = {
		400: ["Orders(title='x')", "Orders?$top=x", "Orders?$expand=(x)", "Orders?$expand=nothing", "Orders?$select=nothing",
			`Orders(${ORDER})/nothing`, ...["number eq", "number eq )", "(number eq 1", "contains(title 'x')", "items/any(5)"].map(filter)],
		501: ["", "(1)", "Nothing(1)", "Orders?$expand=*", "Orders?$orderby=length(title)", "Orders?$orderby=customer/$count",
			...["number eq 1 # 2", "number eq 1 2"].map(filter)]
	};
	for (const [status, paths] of Object.entries(wrong)) {
		for (const path of paths) expect.soft([path, (await get(path)).status]).toEqual([path, Number(status)]);
	}
});

test("what OData allows and CAP does not", async ({ page }) => {
	const { vault, online, get } = await openVault(page);
	await vault.fetch("Orders", { expand: "items" });
	await online(false);
	expect((await get(filter("items/$count gt 2"))).body.value).toHaveLength(11);
	const same = [["null eq title", "title eq null"],
		["pickup ge 10:00", "pickup ge 10:00:00"], ["not (null ne urgent)", "urgent eq null"]];
	for (const pair of same) {
		const [one, other] = await Promise.all(pair.map(async (text) => (await get(filter(text))).body.value));
		expect(one.length, pair[0]).toBeGreaterThan(0);
		expect(one, pair[0]).toEqual(other);
	}
});

test("$search finds words and phrases in all texts", async ({ page }) => {
	const { vault, online, get } = await openVault(page);
	await vault.fetch("Orders");
	await online(false);
	const titles = async (search) => {
		const { body } = await get(`Orders?$search=${enc(search)}`);
		return [...new Set(body.value.map((o) => o.title))].sort();
	};
	expect(await titles("desk")).toEqual(["Desk", "desk lamp"]);
	expect(await titles("lamp desk")).toEqual(["desk lamp"]);
	expect(await titles("\"office chair\"")).toEqual(["Office chair"]);
	expect(await titles(" ")).toHaveLength(9);
	expect((await get(`Orders?$search=${enc("desk OR chair")}`)).status).toBe(501);
});
