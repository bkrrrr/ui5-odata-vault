// Answers OData V4 requests from the stored rows: a list, one entity, a navigation, a property, a count.

import { segment, segments, typedKey } from "../record/path.js";
import { ODataError, notStored, unsupported } from "./errors.js";
import { parseQuery } from "./options.js";
import { queryList, queryOne } from "./query.js";

const JSON_TYPE = "application/json;odata.metadata=minimal;IEEE754Compatible=true";

/**
 * @typedef {{ status: number, headers: Record<string, string>, body: string }} Answer
 */

/** @returns {Answer} */
export function answer(status, body, headers = {}) {
	const json = body === null ? {} : { "Content-Type": JSON_TYPE };
	return { status, headers: { "OData-Version": "4.0", ...json, ...headers }, body: body === null ? "" : JSON.stringify(body) };
}

/** @returns {Answer} */
export function errorAnswer(error) {
	if (!(error instanceof ODataError)) throw error;
	return answer(error.status, { error: { code: String(error.status), message: error.message } });
}

/**
 * @param {import("./Data.js").Data} data
 * @param {string} url  relative to the service root: "Orders(ID=1)/items?$top=5"
 * @returns {Answer}
 */
export function read(data, url) {
	const at = url.indexOf("?");
	const path = decodeURIComponent(at < 0 ? url : url.slice(0, at));
	const options = parseQuery(at < 0 ? "" : url.slice(at + 1));
	const [first, ...rest] = segments(path).map(segment);
	if (!first) throw unsupported("the service document");
	if (!data.meta.sets[first.name]) throw unsupported(`"${first.name}" (only entity sets can be read)`);

	let set = first.name;
	let rows = first.key ? [entity(data, set, first.key)] : null; // null: the whole set
	let single = !!first.key;
	for (const [i, step] of rest.entries()) {
		if (step.name === "$count" && !single && i === rest.length - 1) {
			const { count } = queryList(data, set, rows ?? data.list(set), { ...options, $count: "true" });
			return { ...answer(200, null), headers: { "OData-Version": "4.0", "Content-Type": "text/plain" }, body: String(count) };
		}
		if (!single || step.name.startsWith("$") || step.name.includes(".")) throw unsupported(`"${path}"`);
		const { properties } = data.info(set);
		if (step.name in properties && i === rest.length - 1) {
			const value = rows[0][step.name] ?? null;
			if (value === null) return answer(204, null);
			const etag = rows[0]["@odata.etag"];
			return answer(200, { "@odata.context": `$metadata#${path}`, ...etag ? { "@odata.etag": etag } : {}, value });
		}
		const nav = data.navigation(set, step.name);
		rows = data.related(set, rows[0], step.name);
		set = nav.set;
		single = !nav.many;
		if (step.key) {
			const wanted = data.keyOf(set, keyRow(data, set, step.key));
			rows = rows.filter((r) => data.keyOf(set, r) === wanted);
			if (!rows.length) throw new ODataError(404, `"${path}" does not exist`);
			single = true;
		}
	}
	if (single) {
		if (!rows.length) return answer(204, null); // a navigation to one that is empty
		return answer(200, { "@odata.context": `$metadata#${set}/$entity`, ...queryOne(data, set, rows[0], options) });
	}
	const { value, count } = queryList(data, set, rows ?? data.list(set), options);
	return answer(200, { "@odata.context": `$metadata#${set}`, ...count === null ? {} : { "@odata.count": count }, value });
}

/** A key as the URL has it, with the values as the rows have them */
export function keyRow(data, set, key) {
	const { keys, properties } = data.info(set);
	return Object.fromEntries(keys.map((k) => {
		const raw = key[k] ?? (keys.length === 1 ? key["#0"] : undefined);
		if (raw === undefined) throw new ODataError(400, `${set}: the key field "${k}" is missing`);
		return [k, typedKey(raw, properties[k])];
	}));
}

function entity(data, set, key) {
	const found = data.get(set, data.keyOf(set, keyRow(data, set, key)));
	if (found) return found.row;
	const name = `${set}(${Object.values(key).join(",")})`;
	throw data.complete.has(set) ? new ODataError(404, `${name} does not exist`) : notStored(name);
}
