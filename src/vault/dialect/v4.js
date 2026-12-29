// OData V4 as it is sent and stored: the engine speaks it, so there is little to translate.

const JSON_TYPE = "application/json;odata.metadata=minimal;IEEE754Compatible=true";

/**
 * How a service talks. The stored rows and the engine are V4 for both versions.
 * @typedef {object} Dialect
 * @property {import("../../record/metadata.js").ServiceMetadata} meta  with V4 types
 * @property {Record<string, string>} headers  for reading
 * @property {string} contentType  of a body that is sent
 * @property {string} updateMethod
 * @property {string} count  the query option that asks for all rows' number
 * @property {(set: string, field: string) => string} typeOf  the service's own Edm type
 * @property {(value: any, type: string) => string} literal  a key's value in a URL
 * @property {(set: string, json: any) => any} row  an entity as sent → as stored, nested rows included
 * @property {(set: string, json: any) => { rows: any[], next: string | null }} page
 * @property {(set: string, body: any) => any} body  what a change sends
 * @property {(request: AppRequest) => InnerRequest} request  the app's request → the engine's
 * @property {(answer: import("../engine.js").Answer, request: InnerRequest) => import("../engine.js").Answer} answer
 * @property {(answer: import("../engine.js").Answer) => import("../engine.js").Answer} batch
 *
 * @typedef {{ method: string, url: string, headers?: Record<string, string>, body?: string | null }} AppRequest
 *   url: relative to the service
 * @typedef {AppRequest & { set?: string, property?: string }} InnerRequest
 */

/** @returns {Dialect} */
export function v4(meta) {
	return {
		meta,
		headers: { Accept: JSON_TYPE, "OData-MaxVersion": "4.0", "OData-Version": "4.0" },
		contentType: "application/json;charset=UTF-8;IEEE754Compatible=true",
		updateMethod: "PATCH",
		count: "$count=true",
		typeOf: (set, field) => meta.sets[set].properties[field],
		literal: (value, type) => (type === "Edm.String" ? `'${String(value).replace(/'/g, "''")}'` : String(value)),
		row: (_, json) => json,
		page: (_, json) => ({ rows: json.value, next: json["@odata.nextLink"] ?? null }),
		body: (_, body) => body,
		request: (request) => request,
		answer: (answer) => answer,
		batch: (answer) => answer
	};
}
