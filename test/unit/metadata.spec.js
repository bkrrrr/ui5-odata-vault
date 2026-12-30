// What the vault learns from UI5's metadata of real services.
import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { modelsFor, xhrFor } from "./ui5.js";
import { load } from "./core.js";

const { OWN_HEADER } = load("core/http");
const { fromV2, fromV4 } = load("core/metadata");

async function metadataOf(name, version) {
	const traffic = JSON.parse(readFileSync(new URL(`./traffic/${name}.json`, import.meta.url), "utf8"));
	const document = traffic.find((e) => e.url.includes("$metadata")).response;
	const headers = { "OData-Version": "4.0", "Content-Type": "application/xml" };
	const scope = { document: { baseURI: "https://x.test/" }, fetch: async () => new Response(document, { headers }) };
	scope.XMLHttpRequest = xhrFor(scope);
	return (await modelsFor(scope)).requestMetadata({ serviceUrl: `https://x.test/${name}/`, version, headers: { [OWN_HEADER]: name } });
}

test("V4: a RAP service with drafts", async () => {
	const { sets: { Travel, Booking } } = fromV4(await metadataOf("v4-travel", "4.0"));
	expect(Travel.keys).toEqual(["TravelUUID", "IsActiveEntity"]);
	expect(Travel.properties.BeginDate).toBe("Edm.Date");
	expect(Travel.draft).toEqual(expect.objectContaining({ edit: expect.any(String), activate: expect.any(String) }));
	expect(Travel.navigation.to_Booking).toEqual({ set: "Booking", many: true });
	expect(Travel.cascade).toContain("to_Booking");
	expect(Travel.joins.to_Booking).toContainEqual(["IsActiveEntity", "IsActiveEntity"]);
	expect(Booking.joins.to_Travel).toEqual(Travel.joins.to_Booking.map(([own, other]) => [other, own]));
	expect(Travel.labels.BeginDate).toBe("Starting Date");
});

test("V2: associations, their fields and labels", async () => {
	const { sets: { Travel } } = fromV2(await metadataOf("v2-approve", "2.0"));
	expect(Travel.navigation.to_Agency).toEqual({ set: "TravelAgency", many: false });
	expect(Travel.joins.to_Agency).toEqual([["to_Agency_AgencyID", "AgencyID"]]);
	expect(Travel.labels.to_Agency_AgencyID).toBe("Agency");
	expect(Travel.computed).toContain("createdAt");
});
