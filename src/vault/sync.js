// Sends the changes, group by group, and finds out what became of each. Nothing is sent twice: a group is
// marked before it goes out, and if the answer gets lost, the server is asked whether it arrived.

import { httpMessage, parseMultipart } from "../record/batch.js";
import { isTemporary } from "./changes.js";
import { applySaved } from "./drafts.js";
import { ODataError } from "./errors.js";

const messageOf = (json) => json?.error?.message?.value ?? json?.error?.message;
/** The server or the way to it has a problem, not the change: try again later */
const LATER = new Set([401, 408, 429, 502, 503, 504]);

/**
 * @typedef {object} Server  how sync talks to one service
 * @property {(path: string, options?: { method?: string, headers?: Record<string, string>, body?: string }) =>
 *   Promise<{ status: number, headers: Headers, text: string }>} send  throws when it cannot be reached
 *
 * @typedef {import("./changes.js").Change} Change
 */

/** Orders(ID=...,...) for a stored key */
export function entityPath(data, set, key) {
	const { keys } = data.info(set);
	const parts = JSON.parse(key).map((value, i) => {
		const text = data.dialect.literal(value, data.dialect.typeOf(set, keys[i]));
		return keys.length === 1 ? encodeURIComponent(text) : `${keys[i]}=${encodeURIComponent(text)}`;
	});
	return `${set}(${parts.join(",")})`;
}

const parse = (text) => {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
};

/** The row's own fields of an answer, without its nested rows */
function rowOf(data, set, row) {
	const { properties } = data.info(set);
	return Object.fromEntries(Object.entries(row).filter(([f]) => f in properties || f === "@odata.etag"));
}

/** What a change sends: a new row takes its own new rows along */
function bodyOf(changes, change) {
	const body = { ...change.body };
	if (change.kind !== "create") return body; // a list in it would replace the server's: its new rows go on their own
	for (const child of changes.list.filter((c) => c.kind === "create" && c.parent?.set === change.set
		&& c.parent.key === change.key)) {
		(body[child.parent.nav] ??= []).push(bodyOf(changes, child));
	}
	return body;
}

/** Whether a change is sent with the record it belongs to */
function isInRecord(changes, change) {
	const owner = change.parent && changes.find(change.parent.set, change.parent.key);
	return !!owner && ((change.kind === "create" && owner.kind === "create") || !!owner.deep || isInRecord(changes, owner));
}

/** The changes of a group that are requests of their own */
const topOf = (changes, group) => group.filter((c) => !isInRecord(changes, c));

/**
 * A saved draft's changes in one request, since servers take changes of items only through their record: with the
 * complete list of items where something changed. Those that did not change only bring their key.
 */
function deepBodyOf(data, changes, change) {
	const view = changes.over(data);
	const body = (c) => {
		const { navigation, keys, properties, computed } = data.info(c.set), result = { ...c.body };
		const parts = changes.list.filter((p) => p.parent?.set === c.set && p.parent.key === c.key);
		for (const nav of new Set(parts.map((p) => p.parent.nav))) {
			const { set } = navigation[nav];
			result[nav] = view.related(c.set, view.get(c.set, c.key).row, nav).map((row) => {
				const own = changes.find(set, data.keyOf(set, row));
				return { ...Object.fromEntries(data.info(set).keys.map((k) => [k, row[k]])), ...own && body(own) };
			});
		}
		if (c.kind !== "update" || data.get(c.set, c.key)) return result;
		// deleted on the server meanwhile, and the person wants it: all of it
		const known = Object.entries(c.before.row).filter(([f]) => f in properties && !computed.includes(f)
			&& !keys.includes(f) && !NOT_SENT.has(f));
		return { ...Object.fromEntries(known), ...result };
	};
	return body(change);
}
const NOT_SENT = new Set(["HasActiveEntity", "HasDraftEntity", "DraftMessages"]);

/** What has to go before a group: new rows it refers to, and all changes of a draft before that is saved */
function waitsFor(data, changes, group) {
	return group.flatMap((change) => {
		// in one request CAP would save the draft as it was before them
		if (change.kind === "activate") {
			const isOfDraft = (c) => change.rows.some(([set, key]) => c.set === set && c.key === key);
			return changes.list.filter((c) => c !== change && isOfDraft(c));
		}
		const { navigation, joins } = data.info(change.set);
		const row = { ...change.before?.row, ...change.row, ...change.body };
		return Object.entries(joins).filter(([nav]) => !navigation[nav].many).flatMap(([nav, join]) => {
			const values = join.map(([own]) => row[own]);
			const target = navigation[nav].set;
			return changes.list.filter((c) => c.kind === "create" && c.state !== "draft" && c.set === target && !group.includes(c)
				&& join.every(([, other], i) => values[i] != null && c.row[other] === values[i]));
		});
	});
}

/** Whether a field holds a key only this device knows: the server must never get it */
const refersToTemporary = (data, change) => Object.entries(data.info(change.set).joins)
	.filter(([nav]) => !data.info(change.set).navigation[nav].many)
	.some(([, join]) => join.some(([own]) => change.body[own] != null && isTemporary(change.body[own])));

function batchOf(data, changes, group) {
	const { headers: { Accept }, contentType, updateMethod } = data.dialect;
	const methods = { create: "POST", update: updateMethod, delete: "DELETE", activate: "POST" };
	const boundary = `sync_${group[0].id}`, set = `changes_${group[0].id}`;
	const parts = topOf(changes, group).map((change, i) => {
		const sent = change.deep ? deepBodyOf(data, changes, change) : bodyOf(changes, change);
		const path = change.kind === "activate" ? `${entityPath(data, change.set, change.key)}/${change.action}`
			: change.kind !== "create" ? entityPath(data, change.set, change.key)
			: change.parent ? `${entityPath(data, change.parent.set, change.parent.key)}/${change.parent.nav}` : change.set;
		const etag = change.kind === "activate" ? "*" : change.etag; // a draft is one person's
		const headers = [`Accept: ${Accept}`, ...etag ? [`If-Match: ${etag}`] : [],
			...change.kind === "delete" ? [] : [`Content-Type: ${contentType}`]];
		return [`--${set}`, "Content-Type: application/http", "Content-Transfer-Encoding: binary", `Content-ID: ${i + 1}`, "",
			`${methods[change.kind]} ${path} HTTP/1.1`, ...headers, "",
			change.kind === "delete" ? "" : JSON.stringify(data.dialect.body(change.set, sent))].join("\r\n");
	});
	const type = `multipart/mixed;boundary=${set}`;
	const body = [`--${boundary}`, `Content-Type: ${type}`, "", ...parts, `--${set}--`, `--${boundary}--`, ""].join("\r\n");
	const headers = { Accept: "multipart/mixed", "Content-Type": `multipart/mixed;boundary=${boundary}`, "MIME-Version": "1.0" };
	return { body, headers };
}

/** The answers to a group's requests by their order, or the one error for all of them */
function answersOf({ status, headers, text }) {
	if (status >= 300) return { error: { status, message: messageOf(parse(text)) ?? `HTTP ${status}` } };
	const [first] = parseMultipart(headers.get("content-type"), text);
	const read = (part) => {
		const { first: line, headers: own, body } = httpMessage(part.body);
		return { id: Number.parseInt(part.headers["content-id"] ?? own["content-id"], 10), status: Number(line.split(/\s+/)[1]),
			headers: own, body };
	};
	const answers = (first?.parts ?? (first ? [first] : [])).map(read);
	const failed = answers.find((a) => a.status >= 400);
	if (failed) {
		return { error: { status: failed.status, message: messageOf(parse(failed.body)) ?? `HTTP ${failed.status}` } };
	}
	if (!first?.parts) return { error: { status: 502, message: "The server's answer was not understood" } };
	return { answers: answers.map((a, i) => ({ ...a, id: a.id || i + 1 })).sort((a, b) => a.id - b.id) };
}

/** The server gave another key: everything that knows the old one learns it */
function rename(data, changes, set, key, row) {
	const next = data.keyOf(set, row);
	if (next === key) return;
	data.aliases.set(`${set}|${key}`, next);
	const old = Object.fromEntries(data.info(set).keys.map((k, i) => [k, JSON.parse(key)[i]]));
	for (const change of changes.list) {
		if (change.parent?.set === set && change.parent.key === key) change.parent.key = next;
		const { navigation, joins } = data.info(change.set);
		for (const [nav, join] of Object.entries(joins)) {
			if (navigation[nav].many || navigation[nav].set !== set) continue;
			for (const [own, other] of join) {
				for (const fields of [change.body, change.row]) {
					if (fields && fields[own] != null && fields[own] === old[other]) fields[own] = row[other];
				}
			}
		}
	}
}

/** What the server made of a group goes into the stored rows, and the group is done */
function accept(data, changes, group, answers) {
	const top = topOf(changes, group);
	const take = (change, raw) => {
		if (change.kind === "delete") {
			data.remove(change.set, change.key);
			return;
		}
		if (change.kind === "activate") {
			applySaved(data, change.set, change.key);
			if (!raw) return;
			const row = rowOf(data, change.set, raw), key = data.keyOf(change.set, row);
			const known = data.get(change.set, key);
			data.put(change.set, key, { links: {}, from: ["sync"], ...known, row: { ...known?.row, ...row } });
			return;
		}
		const known = data.get(change.set, change.key);
		if (!raw) { // no content: what was sent, of a version nobody knows
			if (known) {
				const row = { ...known.row, ...change.body };
				delete row["@odata.etag"];
				data.put(change.set, change.key, { ...known, row, links: data.linksAfter(change.set, known, row) });
			} else if (change.kind === "create") data.put(change.set, change.key, { row: change.row, links: {}, from: ["sync"] });
			return;
		}
		const row = rowOf(data, change.set, raw);
		for (const [i, child] of changes.list.filter((c) => c.kind === "create" && c.parent?.set === change.set
			&& c.parent.key === change.key).entries()) {
			const siblings = raw[child.parent.nav];
			const keys = data.info(child.set).keys;
			const same = siblings?.find((s) => keys.every((k) => s[k] === child.row[k])) ?? siblings?.[i];
			if (same) take(child, same);
		}
		if (change.kind === "create") rename(data, changes, change.set, change.key, row);
		const from = known?.from ?? ["sync"], merged = { ...known?.row, ...row };
		const links = known ? data.linksAfter(change.set, known, merged) : {};
		const key = data.keyOf(change.set, row), stored = { row: merged, links, from };
		data.put(change.set, key, stored);
		// a draft of it goes on: this is now the version it is based on
		for (const { origin, set } of changes.list) {
			if (origin && set === change.set && data.keyOf(set, origin.row) === key) {
				Object.assign(origin, { etag: row["@odata.etag"], before: stored });
			}
		}
	};
	top.forEach((change, i) => take(change, answers[i]));
	for (const root of top.filter((c) => c.deep)) for (const change of changes.inside(root)) take(change, null);
	changes.remove(group);
}

/** Current state of a row on the server: the row, or null when it is not there */
async function current(server, data, change) {
	const { status, text } = await server.send(entityPath(data, change.set, change.key));
	if (status === 404) return null;
	if (status >= 300) throw new ODataError(status, messageOf(parse(text)) ?? `HTTP ${status}`);
	return rowOf(data, change.set, data.dialect.row(change.set, parse(text)));
}

const equal = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b)
	|| (a != null && b != null && String(a) === String(b));

/**
 * A group whose answer got lost: did it arrive? One change that can tell is enough, since a group is done as a whole.
 * @returns {Promise<{ arrived: boolean | null, answers: (object | null)[] }>}  null: nobody can tell
 */
async function arrived(server, data, changes, group) {
	const top = topOf(changes, group), rows = [];
	let answer = null;
	for (const change of [...top, ...top.filter((c) => c.deep).flatMap((c) => changes.inside(c))]) {
		if (change.kind === "update" && !Object.keys(change.body).length) {
			rows.push(null); // it only leads to what changed inside it
			continue;
		}
		if (change.kind === "create" && data.info(change.set).keys.some((k) => !(k in change.body))) {
			rows.push(null);
			continue;
		}
		const row = await current(server, data, change);
		rows.push(row);
		// a draft that is gone was saved: until then nobody else can take it away
		const done = change.kind === "delete" || change.kind === "activate" ? !row
			: !!row && (change.kind === "create" || Object.entries(change.body).every(([f, v]) => equal(row[f], v)));
		answer ??= done;
	}
	return { arrived: answer, answers: rows };
}

/** Why a group failed: rows that changed on the server are conflicts, everything else is a refusal */
async function judge(server, data, group, error) {
	const based = group.filter((c) => c.kind !== "create" && c.etag);
	let isEdited = false;
	for (const change of [409, 412, 404, 400, 428].includes(error.status) ? based : []) {
		const row = await current(server, data, change);
		if (row && row["@odata.etag"] === change.etag) {
			isEdited ||= row.HasDraftEntity === true;
			continue;
		}
		Object.assign(change, { state: "conflict", server: row,
			message: row ? "Changed on the server in the meantime" : "Deleted on the server in the meantime" });
	}
	if (group.some((c) => c.state === "conflict")) {
		for (const change of group) if (change.state === "sending") change.state = "pending"; // waits with it
	} else if (isEdited && error.status === 409) { // until that draft is saved or discarded
		for (const change of group) Object.assign(change, { state: "pending", message: error.message });
	} else {
		for (const change of group) Object.assign(change, { state: "rejected", message: error.message });
	}
}

/**
 * Sends all changes of a service that can go.
 * @param {object} service
 * @param {import("./Data.js").Data} service.data  what the server sent; gets the results
 * @param {import("./changes.js").Changes} service.changes
 * @param {Server} server
 * @param {() => Promise<void>} save  keeps data and changes; called before and after each group
 * @returns {Promise<number>}  how many changes were sent
 */
export async function sendChanges({ data, changes }, server, save) {
	let sent = 0;
	const tried = new Set();
	for (;;) {
		const groups = new Map();
		for (const c of changes.list) groups.set(c.group, [...groups.get(c.group) ?? [], c]);
		const next = [...groups.values()].find((group) => !tried.has(group[0].group)
			&& group.every((c) => c.state === "pending" || c.state === "sending")
			&& !waitsFor(data, changes, group).length);
		if (!next) return sent;
		tried.add(next[0].group);

		if (next.some((c) => c.state === "sending")) {
			const before = await arrived(server, data, changes, next);
			if (before.arrived === null) {
				const message = "The connection broke while this was being sent. The server may have it already.";
				for (const change of next) Object.assign(change, { state: "unclear", message });
				await save();
				continue;
			}
			if (before.arrived) {
				sent += next.length;
				accept(data, changes, next, before.answers);
				await save();
				continue;
			}
		}
		if (next.some((c) => refersToTemporary(data, c))) {
			const message = "It refers to a new record that the server does not have yet";
			for (const change of next) Object.assign(change, { state: "rejected", message });
			await save();
			continue;
		}
		for (const change of next) {
			change.state = "sending";
			delete change.message;
		}
		await save();
		const response = await server.send("$batch", { method: "POST", ...batchOf(data, changes, next) });
		const { error, answers } = answersOf(response);
		if (error && (LATER.has(error.status) || (response.status >= 300 && response.status !== 400))) {
			// refused before it was looked at
			if (error.status === 401 || error.status === 403) for (const change of next) change.state = "pending";
			await save();
			throw new ODataError(error.status, error.message);
		}
		if (error) await judge(server, data, next, error);
		else {
			sent += next.length;
			const top = topOf(changes, next);
			const rows = answers.map((a, i) => a.body?.trim() && data.dialect.row(top[i].set, parse(a.body)));
			accept(data, changes, next, rows);
		}
		await save();
	}
}
