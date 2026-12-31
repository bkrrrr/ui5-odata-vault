// What the vault learns from UI5's metadata of real services.
import { readFileSync } from "node:fs";
import { expect, test } from "../coverage/page.js";
import { openPage } from "./vault.js";

/** The sets of a service, as core/metadata.js understands them */
async function setsOf(page, name, version) {
	const traffic = JSON.parse(readFileSync(new URL(`./traffic/${name}.json`, import.meta.url), "utf8"));
	const document = traffic.find((e) => e.url.includes("$metadata")).response;
	await page.route(`**/${name}/$metadata*`, (route) => route.fulfill({
		body: document, contentType: "application/xml", headers: { "OData-Version": version }
	}));
	await openPage(page);
	return page.evaluate(async ([service, odata]) => {
		const [models, { fromV2, fromV4 }] = await globalThis.need("ui5/odata/vault/models", "ui5/odata/vault/core/metadata");
		const raw = await models.requestMetadata({ serviceUrl: `/${service}/`, version: odata, headers: {} });
		return (odata === "4.0" ? fromV4 : fromV2)(raw).sets;
	}, [name, version]);
}

test("V4: a RAP service with drafts", async ({ page }) => {
	const { Travel, Booking } = await setsOf(page, "v4-travel", "4.0");
	expect(Travel.keys).toEqual(["TravelUUID", "IsActiveEntity"]);
	expect(Travel.properties.BeginDate).toBe("Edm.Date");
	expect(Travel.draft).toEqual(expect.objectContaining({ edit: expect.any(String), activate: expect.any(String) }));
	expect(Travel.navigation.to_Booking).toEqual({ set: "Booking", many: true });
	expect(Travel.cascade).toContain("to_Booking");
	expect(Travel.joins.to_Booking).toContainEqual(["IsActiveEntity", "IsActiveEntity"]);
	expect(Booking.joins.to_Travel).toEqual(Travel.joins.to_Booking.map(([own, other]) => [other, own]));
	expect(Travel.labels.BeginDate).toBe("Starting Date");
});

test("V2: associations, their fields and labels", async ({ page }) => {
	const { Travel } = await setsOf(page, "v2-approve", "2.0");
	expect(Travel.navigation.to_Agency).toEqual({ set: "TravelAgency", many: false });
	expect(Travel.joins.to_Agency).toEqual([["to_Agency_AgencyID", "AgencyID"]]);
	expect(Travel.labels.to_Agency_AgencyID).toBe("Agency");
	expect(Travel.computed).toContain("createdAt");
});
