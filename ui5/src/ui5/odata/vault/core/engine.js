// Answers OData V4 requests from the stored rows: a list, one entity, a navigation, a property, a count.
sap.ui.define([
	"./urlPath", "./errors", "./media", "./options", "./query"
], (UrlPath, Errors, Media, Options, Query) => {
	"use strict";

	const { segment, segments, typedKey } = UrlPath;
	const { ODataError, notStored, unsupported } = Errors;
	const { fromBase64 } = Media;
	const { parseQuery } = Options;
	const { queryList, queryOne } = Query;

	const JSON_TYPE = "application/json;odata.metadata=minimal;IEEE754Compatible=true";

	/**
	 * @typedef {{ status: number, headers: Record<string, string>, body: string }} Answer
	 * @typedef {{ status: number, headers: Record<string, string>, body: Uint8Array<ArrayBuffer> }} FileAnswer
	 */

	/** @returns {Answer} */
	function answer(status, body, headers = {}) {
		const json = body === null ? {} : { "Content-Type": JSON_TYPE };
		return { status, headers: { "OData-Version": "4.0", ...json, ...headers }, body: body === null ? "" : JSON.stringify(body) };
	}

	/** @returns {Answer} */
	function errorAnswer(error) {
		if (!(error instanceof ODataError)) throw error;
		return answer(error.status, { error: { code: String(error.status), message: error.message } });
	}

	/** "Orders(ID=1)/items?$top=5" → its steps and query options */
	function parseUrl(url) {
		const at = url.indexOf("?");
		const path = decodeURIComponent(at < 0 ? url : url.slice(0, at));
		return { path, steps: segments(path).map(segment), options: parseQuery(at < 0 ? "" : url.slice(at + 1)) };
	}

	/**
	 * @typedef {object} Located  what a path leads to, as far as entities go
	 * @property {string} set
	 * @property {any[] | null} rows  null: the whole set, or the parent's list
	 * @property {boolean} single
	 * @property {{ name: string }[]} rest  $count or a property
	 * @property {{ set: string, row: Record<string, any>, nav: string } | null} parent
	 */

	/** @returns {Located} */
	function start(data, step) {
		if (!step) throw unsupported("the service document");
		const { name, key } = step;
		if (!data.meta.sets[name]) throw unsupported(`"${name}" (only entity sets can be used)`);
		return { set: name, rows: key ? [entity(data, name, key)] : null, single: !!key, rest: [], parent: null };
	}

	/**
	 * @param {Data} data
	 * @param {{ name: string, key: Record<string, string> | null }[]} steps
	 * @returns {Located}
	 */
	function locate(data, [first, ...others], path = "") {
		let at = start(data, first);
		for (const [i, step] of others.entries()) {
			const isLast = i === others.length - 1;
			if (isLast && isEnd(data, at, step.name)) return { ...at, rest: [step] };
			if (!at.single || !at.rows?.length || /^\$|\./.test(step.name)) throw unsupported(`"${path}"`);
			at = follow(data, at, step, isLast);
		}
		return at;
	}

	const isEnd = (data, { set, single }, name) => (name === "$count" ? !single : name in data.info(set).properties);

	/** @param {Located} from @returns {Located} */
	function follow(data, from, { name, key }, isLast) {
		const { set } = from, row = from.rows?.[0], nav = data.navigation(set, name), parent = { set, row, nav: name };
		const at = { set: nav.set, single: !!key || !nav.many, rest: [], parent };
		if (key) return { ...at, rows: [entity(data, nav.set, key)] };
		// a list to add to needs no complete list
		return { ...at, rows: isLast && nav.many ? null : data.related(set, row, name) };
	}

	/**
	 * @param {Data} data
	 * @param {string} url  relative to the service root: "Orders(ID=1)/items?$top=5"
	 * @returns {Answer | FileAnswer}
	 */
	function read(data, url) {
		const { path, steps, options } = parseUrl(url), found = locate(data, steps, path);
		const { set, rows, single, rest: [end] } = found;
		if (end?.name === "$count") return countAnswer(data, found, options);
		if (end) return propertyAnswer(data, found, path);
		if (!single) return listAnswer(data, found, options);
		return rows?.length ? entityAnswer(data, { set, row: rows[0] }, options) : answer(204, null);
	}

	function listOf(data, { set, rows, parent }, options) {
		if (rows) return rows;
		if (parent) return data.related(parent.set, parent.row, parent.nav);
		return data.list(set, /\bIsActiveEntity\b/.test(options.$filter ?? ""));
	}

	function countAnswer(data, found, options) {
		const { count } = queryList(data, found.set, listOf(data, found, options), { ...options, $count: "true" });
		return { status: 200, headers: { "OData-Version": "4.0", "Content-Type": "text/plain" }, body: String(count) };
	}

	function listAnswer(data, found, options) {
		const { value, count } = queryList(data, found.set, listOf(data, found, options), options);
		return answer(200, { "@odata.context": `$metadata#${found.set}`, ...count === null ? {} : { "@odata.count": count }, value });
	}

	/** @param {Located} found */
	function propertyAnswer(data, found, path) {
		const { set, rows, rest: [{ name }] } = found, row = rows?.[0];
		if (row && data.info(set).properties[name] === "Edm.Stream") return fileAnswer(data.medium(set, row, name), path);
		const value = row?.[name] ?? null, etag = row?.["@odata.etag"];
		if (value === null) return answer(204, null);
		return answer(200, { "@odata.context": `$metadata#${path}`, ...etag && { "@odata.etag": etag }, value });
	}

	/** @returns {Answer | FileAnswer} */
	function fileAnswer(medium, path) {
		if (medium === undefined) throw notStored(path);
		if (!medium) return answer(204, null);
		return { status: 200, headers: { "OData-Version": "4.0", "Content-Type": medium.type }, body: fromBase64(medium.data) };
	}

	/** @returns {Answer} */
	function entityAnswer(data, { set, row }, options, status = 200) {
		return answer(status, { "@odata.context": `$metadata#${set}/$entity`, ...queryOne(data, set, row, options) });
	}

	/** A key as the URL has it, with the values as the rows have them */
	function keyRow(data, set, key) {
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
		const name = `${set}(${Object.values(key).join(",")})`, isDraft = fields.IsActiveEntity === false;
		const saved = isDraft ? data.get(set, data.keyOf(set, { ...fields, IsActiveEntity: true })) : null;
		const isGone = data.isComplete(set, isDraft) || saved?.row.HasDraftEntity === false;
		throw isGone ? new ODataError(404, `${name} does not exist`) : notStored(name);
	}

	return { answer, errorAnswer, parseUrl, locate, read, entityAnswer, keyRow };
});
