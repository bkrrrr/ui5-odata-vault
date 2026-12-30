// Answers OData V4 requests from the stored rows: a list, one entity, a navigation, a property, a count.

import { segment, segments, typedKey } from "../record/path.js";
import { ODataError, notStored, unsupported } from "./errors.js";
import { fromBase64 } from "./media.js";
import { parseQuery } from "./options.js";
import { queryList, queryOne } from "./query.js";

const JSON_TYPE = "application/json;odata.metadata=minimal;IEEE754Compatible=true";

/**
 * @typedef {{ status: number, headers: Record<string, string>, body: string }} Answer
 * @typedef {{ status: number, headers: Record<string, string>, body: Uint8Array<ArrayBuffer> }} FileAnswer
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

/** "Orders(ID=1)/items?$top=5" → its steps and query options */
export function parseUrl(url) {
	const at = url.indexOf("?");
	const path = decodeURIComponent(at < 0 ? url : url.slice(0, at));
	return { path, steps: segments(path).map(segment), options: parseQuery(at < 0 ? "" : url.slice(at + 1)) };
}

/**
 * What a path leads to, as far as entities go.
 * @param {import("./Data.js").Data} data
 * @param {{ name: string, key: Record<string, string> | null }[]} steps
 * @returns {{ set: string, rows: object[] | null, single: boolean, rest: { name: string }[],
 *   parent: { set: string, row: object, nav: string } | null }}  rows null: the whole set; rest: $count or a property
 */
export function locate(data, steps, path = "") {
	const [first, ...others] = steps;
	if (!first) throw unsupported("the service document");
	if (!data.meta.sets[first.name]) throw unsupported(`"${first.name}" (only entity sets can be used)`);
	let set = first.name, single = !!first.key, parent = null;
	let rows = first.key ? [entity(data, set, first.key)] : null;
	for (const [i, step] of others.entries()) {
		const last = i === others.length - 1;
		if (last && (step.name === "$count" ? !single : step.name in data.info(set).properties)) {
			return { set, rows, single, parent, rest: [step] };
		}
		if (!single || !rows.length || step.name.startsWith("$") || step.name.includes(".")) throw unsupported(`"${path}"`);
		const nav = data.navigation(set, step.name);
		parent = { set, row: rows[0], nav: step.name };
		// a list to add to or a member by its key needs no complete list
		rows = step.key ? [entity(data, nav.set, step.key)] : null;
		set = nav.set;
		single = !!step.key || !nav.many;
		if (!rows && !(last && nav.many)) rows = data.related(parent.set, parent.row, parent.nav);
	}
	return { set, rows, single, parent, rest: [] };
}

/**
 * @param {import("./Data.js").Data} data
 * @param {string} url  relative to the service root: "Orders(ID=1)/items?$top=5"
 * @returns {Answer | FileAnswer}
 */
export function read(data, url) {
	const { path, steps, options } = parseUrl(url);
	const { set, rows, single, rest: [end], parent } = locate(data, steps, path);
	const list = () => rows ?? (parent ? data.related(parent.set, parent.row, parent.nav) : data.list(set, /\bIsActiveEntity\b/.test(options.$filter ?? "")));
	if (end?.name === "$count") {
		const { count } = queryList(data, set, list(), { ...options, $count: "true" });
		return { status: 200, headers: { "OData-Version": "4.0", "Content-Type": "text/plain" }, body: String(count) };
	}
	if (end && data.info(set).properties[end.name] === "Edm.Stream") {
		if (!rows.length) return answer(204, null);
		const medium = data.medium(set, rows[0], end.name);
		if (medium === undefined) throw notStored(path);
		if (!medium) return answer(204, null);
		return { status: 200, headers: { "OData-Version": "4.0", "Content-Type": medium.type }, body: fromBase64(medium.data) };
	}
	if (end) {
		const value = rows[0]?.[end.name] ?? null;
		if (value === null) return answer(204, null);
		const etag = rows[0]["@odata.etag"];
		return answer(200, { "@odata.context": `$metadata#${path}`, ...etag ? { "@odata.etag": etag } : {}, value });
	}
	if (single) {
		if (!rows.length) return answer(204, null); // a navigation to one that is empty
		return entityAnswer(data, set, rows[0], options);
	}
	const { value, count } = queryList(data, set, list(), options);
	return answer(200, { "@odata.context": `$metadata#${set}`, ...count === null ? {} : { "@odata.count": count }, value });
}

/** @returns {Answer} */
export function entityAnswer(data, set, row, options, status = 200) {
	return answer(status, { "@odata.context": `$metadata#${set}/$entity`, ...queryOne(data, set, row, options) });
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
	const fields = keyRow(data, set, key), wanted = data.keyOf(set, fields);
	const found = data.get(set, wanted) ?? data.get(set, data.aliases.get(`${set}|${wanted}`));
	if (found) return found.row;
	const name = `${set}(${Object.values(key).join(",")})`;
	const isDraft = fields.IsActiveEntity === false;
	const saved = isDraft ? data.get(set, data.keyOf(set, { ...fields, IsActiveEntity: true })) : null;
	throw data.isComplete(set, isDraft) || saved?.row.HasDraftEntity === false ? new ODataError(404, `${name} does not exist`) : notStored(name);
}
