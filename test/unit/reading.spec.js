// Fetching, updating and removing the data, and when the server is asked.
import { expect, test } from "../counting/page.js";
import { intercept } from "./network.js";
import { ORDERS, PICTURES, STOCK, guid, multipart, openVault } from "./vault.js";

const METADATA = `<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx"><edmx:DataServices>
<Schema Namespace="s" xmlns="http://docs.oasis-open.org/odata/ns/edm"><EntityContainer Name="C"><EntitySet Name="Orders" EntityType="s.Order"/>
<EntitySet Name="Parts" EntityType="s.Part"/></EntityContainer>
<EntityType Name="Order"><Key><PropertyRef Name="ID"/></Key><Property Name="ID" Type="Edm.Int32"/>
<Property Name="Status" Type="Edm.String"/><NavigationProperty Name="parts" Type="Collection(s.Part)"/></EntityType>
<EntityType Name="Part"><Key><PropertyRef Name="ID"/></Key><Property Name="ID" Type="Edm.Int32"/></EntityType>
</Schema></edmx:DataServices></edmx:Edmx>`;

const STATUS = { open: (o) => o.Status === "open" };
const SRV = "/srv/";

/** A server of our own: the rows of Orders, two a page */
async function server(page, orders) {
	const state = { orders, up: true };
	const list = (query) => {
		const at = Number(query.get("$skiptoken") ?? 0), isOpen = query.get("$filter")?.includes("open");
		const rows = isOpen ? state.orders.filter(STATUS.open) : state.orders;
		return { value: rows.slice(at, at + 2), ...at + 2 < rows.length && { "@odata.nextLink": `Orders?$skiptoken=${at + 2}` } };
	};
	await intercept(page, ({ url }) => {
		const { pathname, searchParams } = new URL(url);
		if (!state.up) return null;
		if (pathname.endsWith("$metadata")) return { body: METADATA, contentType: "application/xml", headers: { "OData-Version": "4.0" } };
		if (!pathname.endsWith("Orders")) return { status: 500, json: { error: { message: "Out of order" } } };
		return { json: list(searchParams) };
	}, `**${SRV}**`);
	return state;
}
const start = async (page, options) => {
	const all = await openVault(page, { service: SRV, ...options });
	return { ...all, read: async (path) => {
		const { status, body } = await all.get(path);
		return body.value?.map((o) => o.ID) ?? status;
	} };
};
const order = (ID, Status = "open", more = {}) => ({ ID, Status, ...more });

test("all pages are fetched; update takes new, changed and removed rows; reset removes all", async ({ page }) => {
	const s = await server(page, [order(1), order(2), order(3), order(4), order(5)]);
	const { vault, read } = await start(page, { mode: "local" });
	await vault.fetch("Orders");
	expect(await read("Orders")).toEqual([1, 2, 3, 4, 5]);
	s.orders = [order(1, "done"), order(3), order(6)];
	expect(await read("Orders")).toEqual([1, 2, 3, 4, 5]);
	await vault.update();
	expect(await read("Orders")).toEqual([1, 3, 6]);
	expect(await read("Orders?$filter=Status eq 'open'")).toEqual([3, 6]);
	await vault.reset();
	expect((await vault.state()).sets).toEqual([]);
	s.up = false;
	expect(await read("Orders")).toBe(504);
});

test("a second fetch of a set replaces the first; with a name, both are kept", async ({ page }) => {
	const s = await server(page, [order(1, "done"), order(2), order(3, "done")]);
	const { vault, read } = await start(page);
	await vault.fetch("Orders");
	await vault.fetch("Orders", { filter: "Status eq 'open'" });
	expect((await vault.state()).sets.map((x) => [x.name, x.rows])).toEqual([["Orders", 1]]);
	await vault.fetch("Orders", { name: "all" });
	s.orders = [order(2, "done")];
	await vault.fetch("Orders", { filter: "Status eq 'open'" });
	expect((await vault.state()).sets.map((x) => [x.name, x.rows])).toEqual([["Orders", 0], ["all", 3]]);
	s.up = false;
	expect(await read("Orders")).toEqual([1, 2, 3]);
});

test("without fields that connect two sets, the $expand's own links count", async ({ page }) => {
	const s = await server(page, [order(1, "open", { parts: [{ ID: 7 }, { ID: 8 }] }), order(2, "open", { parts: [{ ID: 8 }] })]);
	const { vault, read } = await start(page);
	await vault.fetch("Orders", { expand: "parts" });
	s.up = false;
	expect(await read("Orders(1)/parts")).toEqual([7, 8]);
	expect(await read("Orders(2)/parts")).toEqual([8]);
	expect(await read("Orders?$filter=parts/any(p:p/ID eq 7)")).toEqual([1]);
});

test("a failed fetch or update leaves the data as it was", async ({ page }) => {
	const s = await server(page, [order(1), order(2)]);
	const { vault, read } = await start(page);
	await expect(vault.fetch("Parts")).rejects.toThrow("Out of order");
	await expect(vault.fetch("Nothing")).rejects.toThrow("There is no entity set \"Nothing\"");
	await expect(vault.fetch("Orders", { expand: "parts($filter=ID eq 7)" })).rejects.toThrow("$filter in the $expand of parts");
	await vault.fetch("Orders");
	s.up = false;
	await expect(vault.update()).rejects.toThrow("The server cannot be reached");
	expect(await vault.state()).toMatchObject({ online: false, busy: false, sets: [{ set: "Orders", rows: 2 }] });
	expect(await read("Orders")).toEqual([1, 2]);
});

test("the data is there again after a restart, without the server", async ({ page }) => {
	const s = await server(page, [order(1), order(2)]);
	await (await start(page)).vault.fetch("Orders");
	s.up = false;
	const { vault, read, get } = await start(page);
	expect(await read("Orders")).toEqual([1, 2]);
	expect((await vault.state()).sets).toMatchObject([{ set: "Orders", rows: 2 }]);
	expect((await get("$metadata")).body).toBe(METADATA);
});

test("auto: the server while it answers, the stored data when it does not", async ({ page }) => {
	const { vault, online, get } = await openVault(page);
	await vault.fetch("Orders", { filter: "number lt 1003" });
	expect((await get("Orders/$count")).body).toBe("47");
	expect((await vault.state()).online).toBe(true);
	await online(false);
	expect((await get("Orders/$count")).body).toBe("3");
	expect((await vault.state()).online).toBe(false);
	await online(true);
	expect((await get("Orders/$count")).body).toBe("47");
});

test("local: what is stored comes from the device, everything else from the server", async ({ page }) => {
	const { vault, sent, get } = await openVault(page, { mode: "local" });
	await vault.fetch("Orders", { filter: "number lt 1003" });
	const { length } = sent;
	expect((await get("Orders/$count")).body).toBe("3");
	expect(sent).toHaveLength(length);
	expect((await get("Notes")).body.value).toEqual([{ ID: 1, text: "Hello" }]);
	expect(sent.at(-1)).toContain(`${ORDERS}Notes`);
});

test("an error of the server is not covered up by stored data", async ({ page }) => {
	await server(page, [order(1)]);
	const { vault, read } = await start(page);
	await vault.fetch("Orders");
	expect(await read("Parts")).toBe(500);
});

test("nothing was ever fetched: each request without the server is an error, also in a $batch", async ({ page }) => {
	const { get, sendText, online } = await openVault(page, { isOnline: false });
	expect((await get("Orders")).status).toBe(504);
	const ask = (...paths) => sendText("$batch", multipart("b", paths.map((path) => (
		`Content-Type: application/http\r\n\r\nGET ${path} HTTP/1.1\r\n\r\n`))), "multipart/mixed;boundary=\"b\"");
	const { status, body } = await ask("Orders");
	expect([status, body]).toEqual([200, expect.stringContaining("504 Gateway Timeout")]);
	await online(true);
	expect((await get("Notes")).status).toBe(200);
});

test("a $batch: addresses of all kinds, a file, and what is not of the service", async ({ page }) => {
	const { vault, sendText, online } = await openVault(page, { service: PICTURES });
	await vault.fetch("Products", { media: ["image"] });
	await vault.fetch("Parts", { filter: "ID eq null", media: ["photo"] }); // no rows
	await online(false);
	const get = async (path) => (await sendText("$batch", multipart("b", [
		`Content-Type: application/http\r\n\r\nGET ${path} HTTP/1.1\r\n\r\n`]), "multipart/mixed;boundary=b")).body;
	expect(await get("Products?$top=1")).toContain("200 OK");
	expect(await get(`${PICTURES}Products?$top=1`)).toContain("200 OK");
	expect(await get(`${ORDERS}Notes`)).toContain("501 Not Implemented");
	expect(await get(`Products(${guid(3, 1)})/image`)).toContain("501 Not Implemented");
});

test("fetch, update and reset say what is wrong with them", async ({ page }) => {
	await expect(openVault(page, { services: [] })).rejects.toThrow("which services?");
	await expect(openVault(page, { services: [ORDERS, STOCK], keep: [{ set: "Orders" }] })).rejects.toThrow("which service has Orders?");
	const { vault } = await openVault(page, { services: [ORDERS, STOCK], keep: [{ set: "Orders", service: ORDERS.slice(0, -1) }] });
	await expect(vault.fetch("Orders", { service: "/odata/v4/other" })).rejects.toThrow("was not named at the start");
	await vault.fetch("Customers", { service: ORDERS });
	await vault.reset(); // the other service has nothing yet
	expect((await vault.state()).sets).toMatchObject([{ set: "Orders", fetchedAt: null }]);
});
