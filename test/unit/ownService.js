// A service of our own, for what the test app's services do not have: metadata, and rows by the address asked for.
import { intercept } from "./network.js";

export const ROOT = "/srv/";

/** A $metadata document from its parts: entity types, sets and other elements as XML */
export const edmx = (version, schema) => (version === "4.0"
	? `<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx"><edmx:DataServices>
		<Schema Namespace="s" xmlns="http://docs.oasis-open.org/odata/ns/edm">${schema}</Schema></edmx:DataServices></edmx:Edmx>`
	: `<edmx:Edmx Version="1.0" xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx"
		xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata"><edmx:DataServices m:DataServiceVersion="2.0">
		<Schema Namespace="s" xmlns="http://schemas.microsoft.com/ado/2008/09/edm">${schema}</Schema></edmx:DataServices></edmx:Edmx>`);

export const key = (...names) => `<Key>${names.map((name) => `<PropertyRef Name="${name}"/>`).join("")}</Key>`;
export const properties = (types) => Object.entries(types).map(([name, type]) => `<Property Name="${name}" Type="Edm.${type}"/>`).join("");
/** One container with these sets: name → entity type */
export const container = (sets, more = "") => `<EntityContainer Name="C" xmlns:m="http://schemas.microsoft.com/ado/2007/08/dataservices/metadata"
	m:IsDefaultEntityContainer="true">${Object.entries(sets).map(([name, type]) => (
		`<EntitySet Name="${name}" EntityType="s.${type}"/>`)).join("")}${more}</EntityContainer>`;

/**
 * Answers under /srv/ with what `service` has when it is asked: it may be changed between requests.
 * @param {import("@playwright/test").Page} page
 * @param {{ version: string, metadata: string, answers: Record<string, any> }} service  answers: path → the JSON
 */
export async function serve(page, service) {
	await intercept(page, ({ url }) => {
		const path = decodeURIComponent(url.slice(url.indexOf(ROOT) + ROOT.length));
		if (path.startsWith("$metadata")) {
			return { body: service.metadata, contentType: "application/xml", headers: { "OData-Version": service.version } };
		}
		const json = service.answers[path];
		return json ? { json } : { status: 404, body: "<html>not here</html>" };
	}, `**${ROOT}**`);
	return service;
}
