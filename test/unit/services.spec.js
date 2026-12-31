// Services unlike the test app's: other keys, drafts in every list, inherited types, older OData V2.
import { expect, test } from "../counting/page.js";
import { ROOT, container, edmx, key, properties, serve } from "./ownService.js";
import { openVault } from "./vault.js";

const nav = (name, type, more = "", inside = "") => `<NavigationProperty Name="${name}" Type="${type}" ${more}>${inside}</NavigationProperty>`;
const joins = (pairs) => Object.entries(pairs)
	.map(([own, other]) => `<ReferentialConstraint Property="${own}" ReferencedProperty="${other}"/>`).join("");
const CASCADE = "<OnDelete Action=\"Cascade\"/>";
const DRAFT_ROOT = `<Annotations Target="s.C/Docs"><Annotation Term="com.sap.vocabularies.Common.v1.DraftRoot"><Record>
	<PropertyValue Property="EditAction" String="s.edit"/><PropertyValue Property="ActivationAction" String="s.save"/></Record></Annotation>
	</Annotations><Annotations Target="s.Tag/ID"><Annotation Term="Org.OData.Core.V1.Computed" Bool="true"/></Annotations>`;
const draftFields = { IsActiveEntity: "Boolean", HasActiveEntity: "Boolean", HasDraftEntity: "Boolean" };

/** Documents with items and their notes. The type of the documents inherits its key */
const DOCS = edmx("4.0", `
	${container({ Docs: "Doc", Items: "Item", Notes: "Note", Tags: "Tag", Logs: "Log", Bigs: "Big" })}
	<EntityType Name="Base" Abstract="true">${key("Nr", "IsActiveEntity")}${properties({ Nr: "Int32", ...draftFields })}</EntityType>
	<EntityType Name="Doc" BaseType="s.Base">${properties({ Title: "String" })}<Property Name="Words" Type="Collection(Edm.String)"/>
		${nav("items", "Collection(s.Item)", "Partner=\"doc\"", CASCADE)}${nav("owner", "s.Person")}${nav("tags", "Collection(s.Tag)")}
		${nav("tag", "s.Tag")}${nav("SiblingEntity", "s.Doc")}</EntityType>
	<EntityType Name="Item">${key("Doc", "Pos", "IsActiveEntity")}${properties({ Doc: "Int32", Pos: "Int32", ...draftFields })}
		${nav("doc", "s.Doc", "Partner=\"items\"", joins({ Doc: "Nr" }))}${nav("notes", "Collection(s.Note)", "Partner=\"item\"", CASCADE)}</EntityType>
	<EntityType Name="Note">${key("Doc", "Pos", "No", "IsActiveEntity")}
		${properties({ Doc: "Int32", Pos: "Int32", No: "Int32", Text: "String", ...draftFields })}
		${nav("item", "s.Item", "Partner=\"notes\"", joins({ Doc: "Doc", Pos: "Pos" }))}</EntityType>
	<EntityType Name="Person">${key("ID")}${properties({ ID: "String" })}</EntityType>
	<EntityType Name="Tag">${key("ID")}${properties({ ID: "Guid", Name: "String" })}</EntityType>
	<EntityType Name="Log">${key("At")}${properties({ At: "DateTimeOffset" })}</EntityType>
	<EntityType Name="Big">${key("No")}${properties({ No: "Int64" })}</EntityType>${DRAFT_ROOT}`);

const doc = (Nr, IsActiveEntity, more) => ({ Nr, IsActiveEntity, Title: `Doc ${Nr}`, ...more });
const at = (Nr, isActive) => `Docs(Nr=${Nr},IsActiveEntity=${isActive})`;

/** Offline, with all documents. Drafts come in the list, as with RAP */
async function openDocs(page) {
	const service = await serve(page, { version: "4.0", metadata: DOCS, answers: {
		"Docs?$expand=items($expand=notes)": { value: [
			doc(1, true, { items: [{ Doc: 1, Pos: 1, IsActiveEntity: true, notes: [] }] }),
			doc(2, true, { HasDraftEntity: true, items: [] }), doc(2, false, { HasActiveEntity: true, Title: "Changed", items: [] }),
			doc(3, false, { HasActiveEntity: false, items: [] })
		] },
		Tags: { value: [] }, Logs: { value: [] }, Bigs: { value: [] }
	} });
	const all = await openVault(page, { service: ROOT });
	await all.vault.fetch("Docs", { expand: "items($expand=notes)" });
	for (const set of ["Tags", "Logs", "Bigs"]) await all.vault.fetch(set);
	service.answers = {};
	await all.online(false);
	return { ...all, service };
}

test("a service whose lists have drafts in them", async ({ page }) => {
	const { get } = await openDocs(page);
	const titles = async (path) => (await get(path)).body.value.map((d) => [d.Nr, d.IsActiveEntity]);
	expect(await titles("Docs")).toEqual([[1, true], [2, false], [2, true], [3, false]]);
	expect(await titles("Docs?$filter=IsActiveEntity eq false")).toEqual([[2, false], [3, false]]);
	expect((await get(`${at(2, true)}/SiblingEntity`)).body.Title).toBe("Changed");
	expect((await get(`${at(2, false)}/SiblingEntity`)).body.Title).toBe("Doc 2");
	for (const path of [at(1, true), at(3, false)]) expect((await get(`${path}/SiblingEntity`)).status, path).toBe(204);
	expect((await get(at(1, false))).status).toBe(404); // it would have been in the list
	expect((await get("Tags")).body.value).toEqual([]);
	expect((await get("Docs?$filter=Words eq 'x'")).status).toBe(501);
	const owner = await get(`${at(1, true)}/owner`);
	expect([owner.status, owner.body.error.message]).toEqual([501, expect.stringContaining("leads to no entity set")]);
	const tags = await get(`${at(1, true)}/tags`);
	expect([tags.status, tags.body.error.message]).toEqual([504, expect.stringContaining("$expand=tags")]);
});

test("Edit, and a new item with a note of its own", async ({ page }) => {
	const { get, send, vault } = await openDocs(page);
	expect((await send("POST", `${at(1, true)}/s.edit`, {})).status).toBe(201);
	expect((await send("POST", `${at(1, false)}/s.edit`, {})).status).toBe(400); // it is a draft
	expect((await send("POST", `${at(1, true)}/s.save`, {})).status).toBe(400); // it is none
	await send("PATCH", at(1, false), { Title: "First try" });
	expect((await send("POST", `${at(1, true)}/s.edit`, { PreserveChanges: false })).body.Title).toBe("Doc 1");
	expect((await vault.state()).drafts).toBe(1);
	expect((await send("POST", `${at(1, false)}/items`, { Pos: 2 })).status).toBe(201);
	expect((await send("POST", "Items(Doc=1,Pos=2,IsActiveEntity=false)/notes", { No: 1, Text: "Hello" })).status).toBe(201);
	expect((await send("POST", `${at(1, false)}/s.save`, {})).status).toBe(200);
	expect((await get(`${at(1, true)}?$expand=items($expand=notes)`)).body.items.map((i) => [i.Pos, i.notes.map((n) => n.Text)]))
		.toEqual([[1, []], [2, ["Hello"]]]);
	expect(await vault.state()).toMatchObject({ drafts: 0, pending: 2 });
});

test("the device makes keys: what a service may get, and what it has to give itself", async ({ page }) => {
	const { get, send, vault } = await openDocs(page);
	const { body: made } = await send("POST", "Docs", { Title: "New" });
	expect(made).toMatchObject({ Nr: expect.any(Number), IsActiveEntity: false, Words: [] });
	expect(made.Nr).toBeLessThan(0);
	expect((await get(`${at(made.Nr, false)}/tag`)).status).toBe(504); // only the server knows
	expect((await send("POST", `${at(made.Nr, false)}/s.save`, {})).status).toBe(201);
	const again = await send("POST", `${at(made.Nr, true)}/s.edit`, {});
	expect([again.status, again.body.error.message]).toEqual([409, expect.stringContaining("Sync first")]);
	expect((await send("POST", "Bigs", {})).body.No).toMatch(/^-1\d{9}$/);
	expect((await send("POST", "Tags", { Name: "red" })).body.ID).toMatch(/^[0-9a-f-]{36}$/);
	expect((await send("POST", "Logs", {})).status).toBe(501);
	expect((await send("POST", `${at(1, true)}/tags`, { Name: "blue" })).status).toBe(201);
	expect((await send("POST", "Docs", { Nr: 9, tags: [{ Name: "green" }] })).status).toBe(501);
	expect((await vault.state()).changes.map((c) => [c.set, c.title])).toEqual([
		["Docs", "New"], ["Bigs", expect.any(String)], ["Tags", "red"], ["Tags", "blue"]]);
});

test("a new version of the service without a set: a change of it that was not sent is not lost", async ({ page }) => {
	const { vault, service, online, send } = await openDocs(page);
	service.answers = { "Docs?$expand=items($expand=notes)": { value: [doc(1, true)] }, Logs: { value: [] }, Tags: { value: [] }, Bigs: { value: [] } };
	service.metadata = DOCS.replace("<EntitySet Name=\"Bigs\" EntityType=\"s.Big\"/>", "");
	await send("POST", "Bigs", { No: "5" });
	await online(true);
	await expect(vault.update()).rejects.toThrow("There is no entity set \"Bigs\"");
	expect((await vault.state()).pending).toBe(1);
});

test("rows without their key are not kept", async ({ page }) => {
	const { vault, service, online } = await openDocs(page);
	await online(true);
	service.answers = { "Docs?$filter=Nr eq 1": { value: [{ Title: "Doc 1" }] } };
	await expect(vault.fetch("Docs", { filter: "Nr eq 1" })).rejects.toThrow("A row of Docs without its key");
	await expect(vault.fetch("Docs", { filter: "Nr eq 2" })).rejects.toThrow("HTTP 404"); // it says nothing we could show
});

const SLOTS = edmx("2.0", `
	<EntityType Name="Base">${key("Day", "Start", "Room")}${properties({ Day: "DateTime", Start: "Time", Room: "String" })}</EntityType>
	<EntityType Name="Slot" BaseType="s.Base">${properties({ Text: "String", Until: "DateTimeOffset" })}
		<NavigationProperty Name="Guests" Relationship="s.SlotGuests" FromRole="Slot" ToRole="Guest"/>
		<NavigationProperty Name="Host" Relationship="s.SlotHost" FromRole="Slot" ToRole="Host"/>
		<NavigationProperty Name="Gone" Relationship="s.Nothing" FromRole="Slot" ToRole="Gone"/></EntityType>
	<EntityType Name="Guest">${key("ID")}${properties({ ID: "Int32" })}</EntityType>
	<EntityType Name="Host">${key("ID")}${properties({ ID: "Int32" })}</EntityType>
	<Association Name="SlotGuests"><End Type="s.Slot" Multiplicity="1" Role="Slot"/><End Type="s.Guest" Multiplicity="*" Role="Guest"/></Association>
	<Association Name="SlotHost"><End Type="s.Slot" Multiplicity="*" Role="Slot"/><End Type="s.Host" Multiplicity="1" Role="Host"/></Association>
	<EntityType Name="Paper">${key("ID", "IsActiveEntity")}${properties({ ID: "Int32", IsActiveEntity: "Boolean" })}</EntityType>
	${container({ Slots: "Slot", Guests: "Guest", Papers: "Paper" })}<EntityContainer Name="Other"/></Schema><Schema Namespace="t" xmlns="http://schemas.microsoft.com/ado/2008/09/edm">`);

test("V2 as older services speak it: lists without results, pages of nested lists, dates and times in keys", async ({ page }) => {
	const guest = (ID) => ({ __metadata: { uri: `Guests(${ID})` }, ID });
	const first = { Day: "/Date(1781481600000)/", Start: "PT09H30M00S", Room: "A'1", Text: "Early", Until: "2026-06-15T10:00:00",
		Guests: { results: [guest(1)], __next: "Slots/Guests?$skiptoken=1" } };
	const service = await serve(page, { version: "2.0", metadata: SLOTS, answers: {
		"Slots?$expand=Guests": { d: [first] }, "Slots/Guests?$skiptoken=1": { d: { results: [guest(2)] } },
		Papers: { d: [{ ID: 1, IsActiveEntity: true }] }
	} });
	const { vault, online, get, send } = await openVault(page, { service: ROOT });
	await vault.fetch("Slots", { expand: "Guests" });
	await expect(vault.fetch("Slots", { expand: "Host" })).rejects.toThrow();
	await vault.fetch("Papers");
	service.answers = {};
	await online(false);
	const path = "Slots(Day=datetime'2026-06-15T00:00:00',Start=time'PT09H30M00S',Room='A''1')";
	const { status, body: { d } } = await get(encodeURI(path));
	expect(status).toBe(200);
	expect(d).toMatchObject({ Text: "Early", Day: first.Day, Start: first.Start, Until: "/Date(1781517600000+0000)/" });
	expect(decodeURIComponent(d.__metadata.uri)).toMatch(new RegExp(`${path.replace(/[()']/g, "\\$&")}$`));
	expect((await get(`${encodeURI(path)}/Guests`)).body.d.results.map((g) => g.ID)).toEqual([1, 2]);
	expect((await send("POST", "Papers", { ID: 2 })).status).toBe(501); // a new draft: V2 has no actions for it
});

test("a $metadata nobody can read", async ({ page }) => {
	const service = await serve(page, { version: "2.0", metadata: "<html>Please sign in</html>", answers: {} });
	const { vault } = await openVault(page, { service: ROOT });
	await expect(vault.fetch("Slots")).rejects.toThrow("cannot be read");
	service.metadata = SLOTS;
	service.answers = { Papers: { d: [] } };
	await vault.fetch("Papers");
	expect((await vault.state()).sets).toMatchObject([{ set: "Papers", rows: 0 }]);
});
