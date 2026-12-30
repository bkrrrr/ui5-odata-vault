// Fetching, updating and removing the data, and when the server is asked.
import { expect, test } from "@playwright/test";
import { Vault, memoryStore } from "../../src/vault/index.js";
import { modelsFor, xhrFor } from "./ui5.js";
import { ROOT, openVault } from "./vault.js";

const METADATA = `<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx"><edmx:DataServices>
<Schema Namespace="s" xmlns="http://docs.oasis-open.org/odata/ns/edm"><EntityContainer Name="C"><EntitySet Name="Orders" EntityType="s.Order"/>
<EntitySet Name="Parts" EntityType="s.Part"/></EntityContainer>
<EntityType Name="Order"><Key><PropertyRef Name="ID"/></Key><Property Name="ID" Type="Edm.Int32"/>
<Property Name="Status" Type="Edm.String"/><NavigationProperty Name="parts" Type="Collection(s.Part)"/></EntityType>
<EntityType Name="Part"><Key><PropertyRef Name="ID"/></Key><Property Name="ID" Type="Edm.Int32"/></EntityType>
</Schema></edmx:DataServices></edmx:Edmx>`;

/** A server of our own: the rows of Orders, two a page */
function server(orders) {
	const state = { orders, up: true };
	state.scope = {
		document: { baseURI: "https://x.test/" }, navigator: { onLine: true },
		fetch: async (input) => {
			if (!state.up) throw new TypeError("no route");
			const url = new URL(typeof input === "string" ? input : input.url);
			if (url.pathname.endsWith("$metadata")) return new Response(METADATA);
			if (!url.pathname.endsWith("Orders")) return Response.json({ error: { message: "Out of order" } }, { status: 500 });
			const at = Number(url.searchParams.get("$skiptoken") ?? 0);
			const open = (url.searchParams.get("$filter") ?? "").includes("open");
			const rows = state.orders.filter((o) => !open || o.Status === "open");
			const more = at + 2 < rows.length ? { "@odata.nextLink": `Orders?$skiptoken=${at + 2}` } : {};
			return Response.json({ value: rows.slice(at, at + 2), ...more });
		}
	};
	state.scope.XMLHttpRequest = xhrFor(state.scope);
	state.read = async (path) => {
		const response = await state.scope.fetch(`https://x.test/srv/${path}`);
		return (await response.json()).value?.map((o) => o.ID) ?? response.status;
	};
	return state;
}
const start = async (s, options) => Vault.start({ services: ["/srv"], scope: s.scope, models: await modelsFor(s.scope), store: memoryStore(), automatic: false, ...options });
const order = (ID, Status = "open", more = {}) => ({ ID, Status, ...more });

test("all pages are fetched; update takes new, changed and removed rows; reset removes all", async () => {
	const s = server([order(1), order(2), order(3), order(4), order(5)]);
	const vault = await start(s, { mode: "local" });
	await vault.fetch("Orders");
	expect(await s.read("Orders")).toEqual([1, 2, 3, 4, 5]);
	s.orders = [order(1, "done"), order(3), order(6)];
	expect(await s.read("Orders")).toEqual([1, 2, 3, 4, 5]);
	await vault.update();
	expect(await s.read("Orders")).toEqual([1, 3, 6]);
	expect(await s.read("Orders?$filter=Status eq 'open'")).toEqual([3, 6]);
	await vault.reset();
	expect(vault.state.sets).toEqual([]);
	s.up = false;
	expect(await s.read("Orders")).toBe(504);
});

test("a second fetch of a set replaces the first; with a name, both are kept", async () => {
	const s = server([order(1, "done"), order(2), order(3, "done")]);
	const vault = await start(s);
	await vault.fetch("Orders");
	await vault.fetch("Orders", { filter: "Status eq 'open'" });
	expect(vault.state.sets.map((x) => [x.name, x.rows])).toEqual([["Orders", 1]]);
	await vault.fetch("Orders", { name: "all" });
	s.orders = [order(2, "done")];
	await vault.fetch("Orders", { filter: "Status eq 'open'" });
	expect(vault.state.sets.map((x) => [x.name, x.rows])).toEqual([["Orders", 0], ["all", 3]]);
	s.up = false;
	expect(await s.read("Orders")).toEqual([1, 2, 3]);
});

test("without fields that connect two sets, the $expand's own links count", async () => {
	const s = server([order(1, "open", { parts: [{ ID: 7 }, { ID: 8 }] }), order(2, "open", { parts: [{ ID: 8 }] })]);
	const vault = await start(s);
	await vault.fetch("Orders", { expand: "parts" });
	s.up = false;
	expect(await s.read("Orders(1)/parts")).toEqual([7, 8]);
	expect(await s.read("Orders(2)/parts")).toEqual([8]);
	expect(await s.read("Orders?$filter=parts/any(p:p/ID eq 7)")).toEqual([1]);
});

test("a failed fetch or update leaves the data as it was", async () => {
	const s = server([order(1), order(2)]);
	const vault = await start(s);
	await expect(vault.fetch("Parts")).rejects.toThrow("Out of order");
	await expect(vault.fetch("Nothing")).rejects.toThrow("There is no entity set \"Nothing\"");
	await expect(vault.fetch("Orders", { expand: "parts($filter=ID eq 7)" })).rejects.toThrow("$filter in the $expand of parts");
	await vault.fetch("Orders");
	s.up = false;
	await expect(vault.update()).rejects.toThrow("The server cannot be reached");
	expect(vault.state).toMatchObject({ online: false, busy: false, sets: [{ set: "Orders", rows: 2 }] });
	expect(await s.read("Orders")).toEqual([1, 2]);
});

test("the data is there again after a restart, without the server", async () => {
	const entries = new Map(), s = server([order(1), order(2)]);
	const first = await start(s, { store: memoryStore(entries) });
	await first.fetch("Orders");
	await first.stop();
	s.up = false;
	const second = await start(s, { store: memoryStore(entries) });
	expect(await s.read("Orders")).toEqual([1, 2]);
	expect(second.state.sets).toMatchObject([{ set: "Orders", rows: 2 }]);
	expect(await (await s.scope.fetch("https://x.test/srv/$metadata")).text()).toBe(METADATA);
});

test("auto: the server while it answers, the stored data when it does not", async ({ baseURL }) => {
	const { vault, scope, get } = await openVault({ baseURL });
	await vault.fetch("Orders", { filter: "number lt 1003" });
	expect((await get("Orders/$count")).body).toBe("47");
	expect(vault.state.online).toBe(true);
	scope.navigator.onLine = false;
	expect((await get("Orders/$count")).body).toBe("3");
	expect(vault.state.online).toBe(false);
	scope.navigator.onLine = true;
	expect((await get("Orders/$count")).body).toBe("47");
});

test("local: what is stored comes from the device, everything else from the server", async ({ baseURL }) => {
	const { vault, scope, get } = await openVault({ baseURL, mode: "local" });
	await vault.fetch("Orders", { filter: "number lt 1003" });
	const sent = scope.sent.length;
	expect((await get("Orders/$count")).body).toBe("3");
	expect(scope.sent.length).toBe(sent);
	expect((await get("Notes")).body.value).toEqual([{ ID: 1, text: "Hello" }]);
	expect(scope.sent.at(-1)).toContain(`${ROOT}Notes`);
});

test("an error of the server is not covered up by stored data", async () => {
	const s = server([order(1)]);
	const vault = await start(s);
	await vault.fetch("Orders");
	s.scope.navigator.onLine = true;
	expect(await s.read("Parts")).toBe(500);
});
