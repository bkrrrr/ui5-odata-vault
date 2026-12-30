// Changes made while offline: what the app's POST, PATCH and DELETE do to the local data, and the list of
// them that is sent later. What the server sent stays as it is; the changes are laid over it.

import { isDraftSet, isInside } from "../record/metadata.js";
import { activate, applySaved, canDraft, draftAction, edit, saveOnServer } from "./drafts.js";
import { toBase64 } from "./media.js";
import { answer, entityAnswer, locate, parseUrl } from "./engine.js";
import { ODataError, notStored, unsupported } from "./errors.js";

/**
 * @typedef {object} Change
 * @property {number} id  their order
 * @property {number} group  changes with the same number are sent together: all of them or none
 * @property {"create" | "update" | "delete" | "activate" | "upload"} kind  activate: saves a draft that is on
 *   the server, by the draft's key; upload: an image or file of a row
 * @property {string} set
 * @property {string} key  the row's key, as Data has it
 * @property {Record<string, any>} body  what is sent: the fields the app set
 * @property {Record<string, any>} [row]  create: the whole row as it is shown
 * @property {{ set: string, key: string, nav: string }} [parent]  the row in whose list it was made; the others have it
 *   if they came with a draft
 * @property {boolean} [deep]  the change of a record that is sent as one, with the changes of its items
 * @property {string} [field]  upload: where it belongs
 * @property {import("./media.js").Medium | null} [medium]  upload: null removes it
 * @property {string} [action]  activate: the service's action
 * @property {[string, string][]} [rows]  activate: the draft's rows, as [set, key]
 * @property {Origin} [origin]  of a draft's row: the saved one it was copied from
 * @property {string} [etag]  the version it was based on
 * @property {import("./Data.js").StoredRow} [before]  the row it was based on
 * @property {"draft" | "pending" | "sending" | "conflict" | "rejected" | "unclear"} state
 * @property {string} [message]  why the server did not take it
 * @property {object | null} [server]  conflict: the server's row now, null when it was deleted
 */

/**
 * @typedef {object} Origin
 * @property {Record<string, any>} row  as the app saw it, with changes that were not sent yet
 * @property {import("./Data.js").StoredRow["links"]} links
 * @property {string} [etag]  the version on the server
 * @property {import("./Data.js").StoredRow} [before]
 * @property {{ nav: string, set: string, key: string, row: object, before?: import("./Data.js").StoredRow }[]} children
 */

const NUMBER_KEYS = /^Edm\.(?:Int32|Int64|Decimal)$/;
const FIRST_NUMBER = -1_000_000_000;

/** Keys the device makes up until the server gives the real one: far from any real number, or marked */
export const isTemporary = (value) => (typeof value === "string" && value.startsWith("$new-"))
	|| (value !== null && /^-?\d+$/.test(String(value)) && Number(value) <= FIRST_NUMBER);

function guid() {
	const b = crypto.getRandomValues(new Uint8Array(16));
	b[6] = b[6] & 0x0f | 0x40;
	b[8] = b[8] & 0x3f | 0x80;
	const hex = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
	return hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
}

export class Changes {
	/** @param {Change[]} list */
	constructor(list = []) {
		this.list = list;
	}

	copy() {
		// files are big, and an upload is never changed inside
		return new Changes(this.list.map((c) => (c.kind === "upload" ? { ...c } : structuredClone(c))));
	}

	get nextId() {
		return Math.max(0, ...this.list.map((c) => c.id)) + 1;
	}

	/** The latest change of a row: a discarded draft may be followed by a new one with the same key */
	find(set, key) {
		return this.list.filter((c) => c.set === set && c.key === key
			&& c.kind !== "activate" && c.kind !== "upload").at(-1) ?? null;
	}

	/** The images and files of a row that are not sent yet */
	uploads(set, key) {
		return this.list.filter((c) => c.kind === "upload" && c.set === set && c.key === key);
	}

	/** The change that saves a draft on the server @param {string} key  the draft's */
	saving(set, key) {
		return this.list.find((c) => c.set === set && c.key === key && c.kind === "activate") ?? null;
	}

	/** Changes that were made inside this one: a new row's own new rows */
	inside(change) {
		const direct = this.list.filter((c) => c.parent?.set === change.set && c.parent.key === change.key);
		return direct.flatMap((c) => [c, ...this.inside(c)]);
	}

	remove(changes) {
		this.list = this.list.filter((c) => !changes.includes(c));
	}

	/** Two groups become one */
	join(group, other) {
		if (group === other) return;
		const [first, second] = [Math.min(group, other), Math.max(group, other)];
		for (const c of this.list) if (c.group === second) c.group = first;
	}

	/**
	 * The stored rows with the changes laid over them.
	 * @param {import("./Data.js").Data} base
	 */
	over(base) {
		const data = base.copy();
		for (const c of this.list) {
			if (c.kind === "create") {
				data.put(c.set, c.key, { row: c.row, links: linksOfNew(data, c), from: [] });
				const saved = c.origin && data.keyOf(c.set, { ...c.row, IsActiveEntity: true });
				const active = saved && data.get(c.set, saved);
				if (active) data.put(c.set, saved, { ...active, row: { ...active.row, HasDraftEntity: true } });
				const owner = c.parent && data.get(c.parent.set, c.parent.key);
				if (owner?.links[c.parent.nav]) {
					const list = [...owner.links[c.parent.nav], c.key];
					data.put(c.parent.set, c.parent.key, { ...owner, links: { ...owner.links, [c.parent.nav]: list } });
				}
				continue;
			}
			if (c.kind === "activate") {
				if (c.state !== "rejected") applySaved(data, c.set, c.key); // else the person still has the draft
				continue;
			}
			const stored = data.get(c.set, c.key) ?? c.before;
			if (c.kind === "upload") {
				const row = { ...stored.row, ...fileFields(data, c.set, c.field, c.medium) };
				data.put(c.set, c.key, { ...stored, row });
				continue;
			}
			if (c.kind === "update") {
				const row = { ...stored.row, ...c.body };
				data.put(c.set, c.key, { ...stored, row, links: data.linksAfter(c.set, stored, row) });
				continue;
			}
			for (const [set, key] of withChildren(data, c.set, c.key)) data.remove(set, key);
			if (stored.row.IsActiveEntity !== false) continue;
			const key = data.keyOf(c.set, { ...stored.row, IsActiveEntity: true }), saved = data.get(c.set, key);
			if (saved) data.put(c.set, key, { ...saved, row: { ...saved.row, HasDraftEntity: false } }); // discarded
		}
		return data;
	}
}

/** What an upload changes in its row: the server also keeps the content type, where the service has a field for it */
export function fileFields(data, set, field, medium) {
	const typeField = data.info(set).mediaTypes[field];
	return { [field]: medium, ...medium && typeField ? { [typeField]: medium.type } : {} };
}

/** The rows that belong to a new one. Its items follow; for others, a draft has those of its saved row */
function linksOfNew(data, /** @type {Change} */ { set, row = {}, origin }) {
	const { navigation, joins } = data.info(set), links = {};
	for (const nav of Object.keys(navigation)) {
		if (nav === "SiblingEntity" || nav === "DraftAdministrativeData") continue;
		const { many } = navigation[nav];
		if (joins[nav] || isInside(data.meta.sets, set, nav)) {
			if (many) links[nav] = [];
		} else if (origin && nav in origin.links) links[nav] = origin.links[nav];
		else if (many) links[nav] = null; // only the server knows
	}
	if (!origin) return links;
	const { IsActiveEntity, HasActiveEntity, HasDraftEntity, DraftMessages } = row;
	const before = { ...origin.row, IsActiveEntity, HasActiveEntity, HasDraftEntity, DraftMessages };
	return data.linksAfter(set, { row: before, links }, row);
}

/** A row and those that are deleted with it, as [set, key] */
function withChildren(data, set, key) {
	const stored = data.get(set, key);
	if (!stored) return [];
	return [[set, key], ...data.info(set).cascade.flatMap((nav) => {
		let rows;
		try {
			rows = data.related(set, stored.row, nav);
		} catch (error) {
			if (error instanceof ODataError) return []; // they are not on the device
			throw error;
		}
		const target = data.navigation(set, nav).set;
		return rows.flatMap((row) => withChildren(data, target, data.keyOf(target, row)));
	})];
}

/** The app's fields, checked; its own annotations and nested rows apart */
function fieldsOf(data, set, body) {
	const { properties, navigation } = data.info(set);
	const fields = {}, nested = {};
	for (const [name, value] of Object.entries(body)) {
		if (name in navigation) {
			if (!Array.isArray(value)) throw unsupported(`creating ${set}/${name} together with ${set}`);
			nested[name] = value;
		} else if (properties[name] === "Edm.Stream" && typeof value === "string") throw unsupported(`uploading ${set}/${name}`);
		else if (name in properties) fields[name] = value;
		else if (name.includes("@odata.bind")) throw unsupported(name);
		else if (!name.includes("@")) throw new ODataError(400, `${set} has no property "${name}"`);
	}
	return { fields, nested };
}

/**
 * Does one POST, PATCH or DELETE of the app on the local data.
 * @param {import("./Data.js").Data} base  what the server sent
 * @param {Changes} changes  gets the change
 * @param {{ method: string, url: string, headers?: Record<string, string>, body?: any }} request  url: relative to the
 *   service root; body: text, or bytes of a PUT
 * @param {number} group
 * @param {boolean} anySet  also create in entity sets that were never fetched
 * @returns {import("./engine.js").Answer}
 */
export function write(base, changes, { method, url, headers, body }, group, anySet) {
	const data = changes.over(base);
	const { path, steps, options } = parseUrl(url);
	const action = method === "POST" ? draftAction(data, steps) : null;
	if (action) {
		return draft(base, changes, data, { ...action, path, step: steps[0], options, given: JSON.parse(body || "{}") }, group);
	}
	const { set, rows, single, parent, rest } = locate(data, steps, path);
	const [end] = rest, isFile = end && data.info(set).properties[end.name] === "Edm.Stream";
	if (isFile && single && (method === "PUT" || method === "DELETE")) {
		if (!rows.length) throw new ODataError(404, `"${path}" does not exist`);
		const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body ?? new Uint8Array();
		const type = headers?.["content-type"] || "application/octet-stream";
		checkNoDraft(data, changes, set, rows[0]);
		upload(data, base, changes, set, data.keyOf(set, rows[0]), end.name,
			method === "PUT" ? { type, data: toBase64(bytes) } : null);
		return answer(204, null);
	}
	if (rest.length || method === "PUT") throw unsupported(`${method} ${path}`);
	const given = body ? JSON.parse(body) : {};

	if (method === "POST") {
		if (single) throw unsupported(`${method} ${path}`);
		if (!anySet && !parent && !data.fetched.has(set)) throw notStored(`the list ${set}`);
		if (parent) checkNoDraft(data, changes, parent.set, parent.row);
		const owner = parent && { ...parent, key: data.keyOf(parent.set, parent.row) };
		const row = create(data, changes, set, given, group, owner);
		return rowAnswer(changes.over(base), set, row, options, 201);
	}
	if (!single) throw unsupported(`${method} ${path}`);
	if (!rows.length) throw new ODataError(404, `"${path}" does not exist`);
	const key = data.keyOf(set, rows[0]);
	checkNoDraft(data, changes, set, rows[0]);

	if (method === "PATCH") {
		const { keys } = data.info(set);
		const { fields, nested } = fieldsOf(data, set, given);
		if (Object.keys(nested).length) throw unsupported(`${set} with nested rows in a PATCH`);
		for (const k of keys) delete fields[k];
		updateRow(base, changes, set, key, fields, group);
		const view = changes.over(base);
		return entityAnswer(view, set, view.get(set, key).row, { $select: options.$select ?? "*" });
	}
	if (method !== "DELETE") throw unsupported(`${method} ${path}`);
	removeRow(data, base, changes, set, key, group);
	return answer(204, null);
}

/**
 * An image or file for a row, or none. In a draft on the device it is saved with the draft, else it is sent on its own.
 * @param {{ etag?: string, before?: import("./Data.js").StoredRow }} [based]  the version it is based on, if
 *   that is not the stored one
 */
export function upload(data, base, changes, set, key, field, medium, based = {}) {
	const known = changes.find(set, key);
	if (known?.state === "draft") {
		updateRow(base, changes, set, key, fileFields(data, set, field, medium), known.group);
		return;
	}
	checkFree(known);
	const last = changes.uploads(set, key).find((c) => c.field === field);
	checkFree(last ?? null);
	if (last) {
		Object.assign(last, { medium, state: last.state === "rejected" ? "pending" : last.state });
		return;
	}
	const before = based.before ?? base.get(set, key) ?? undefined;
	insert(changes, { group: -changes.nextId, kind: "upload", set, key, field, medium, body: {},
		etag: based.etag ?? before?.row["@odata.etag"], before, state: "pending" });
}

/** Edit, save or check a draft. To discard it is a DELETE */
function draft(base, changes, data, { set, does, path, step, options, given }, group) {
	if (!canDraft(data.info(set))) throw unsupported(`"${path}": drafts of this service`);
	const row = /** @type {Record<string, any>} */ (locate(data, [step], path).rows?.[0]);
	if (does === "edit") {
		const key = edit(data, base, changes, set, row, given.PreserveChanges), view = changes.over(base);
		return rowAnswer(view, set, view.get(set, key).row, options, 201);
	}
	if (row.IsActiveEntity !== false) throw new ODataError(400, `"${path}": it is not a draft`);
	const isLocal = changes.find(set, data.keyOf(set, row))?.state === "draft";
	if (does === "activate") {
		const { key, isNew } = isLocal ? activate(data, base, changes, set, row, group)
			: saveOnServer(data, base, changes, set, row, path.slice(path.indexOf("/") + 1));
		const view = changes.over(base);
		return rowAnswer(view, set, view.get(set, key).row, options, isNew ? 201 : 200);
	}
	return rowAnswer(data, set, row, options, 200); // only the server can check it: when it is sent
}

/** A row that was just made, with an $expand as far as the rows are on the device */
function rowAnswer(view, set, row, options, status) {
	try {
		return entityAnswer(view, set, row, options, status);
	} catch (error) {
		if (!(error instanceof ODataError) || !options.$expand) throw error;
		return entityAnswer(view, set, row, { $select: options.$select ?? "*" }, status);
	}
}

const finalError = (message) => {
	const error = new ODataError(409, message);
	error.final = true;
	return error;
};

/** A change that may have reached the server must not be changed any more @param {Change | null} change */
export function checkFree(change) {
	if (change?.state !== "sending" && change?.state !== "unclear") return;
	// the server may have it, or get it later
	throw finalError("The connection broke while this was being sent. Sync first, then change it.");
}

/** The same for all changes of a row: an upload gives it a new version too */
export function checkRowFree(changes, set, key) {
	for (const change of [changes.find(set, key), ...changes.uploads(set, key)]) checkFree(change);
}

/** A saved record that has a draft on the device is only changed through that */
export function checkNoDraft(data, changes, set, row) {
	if (!isDraftSet(data.info(set)) || !row.IsActiveEntity) return;
	const key = data.keyOf(set, { ...row, IsActiveEntity: false }), saving = changes.saving(set, key);
	if (saving && saving.state !== "rejected") {
		throw finalError("Its draft was saved and is not sent yet. Sync first, then change it.");
	}
	if (changes.find(set, key)?.state === "draft") throw finalError("This record is being edited: save or discard the draft first");
}

/** @param {Changes} changes @param {Omit<Change, "id">} change */
export function insert(changes, change) {
	const added = /** @type {Change} */ ({ id: changes.nextId, ...change });
	changes.list.push(added);
	return added;
}

/**
 * Changes fields of a row.
 * @param {{ etag?: string, before?: import("./Data.js").StoredRow, parent?: Change["parent"] | null }} [based]  the
 *   version it is based on, if that is not the stored one
 */
export function updateRow(base, changes, set, key, fields, group, based = {}) {
	const known = changes.find(set, key);
	checkRowFree(changes, set, key);
	changes.remove(changes.uploads(set, key).filter((c) => c.field in fields)); // the file is another one now
	if (!known) {
		const before = based.before ?? base.get(set, key);
		return insert(changes, { group, kind: "update", set, key, body: fields, etag: based.etag ?? before.row["@odata.etag"],
			before, state: "pending", ...based.parent && { parent: based.parent } });
	}
	Object.assign(known.body, fields);
	if (known.row) Object.assign(known.row, fields);
	if (based.parent) known.parent ??= based.parent;
	if (known.state === "draft") return known;
	changes.join(known.group, group);
	// corrected: the whole group may go again
	for (const c of changes.list) if (c.group === known.group && c.state === "rejected") c.state = "pending";
	return known;
}

/** Deletes a row and what is inside it: a new one is just forgotten */
export function removeRow(data, base, changes, set, key, group, based = {}) {
	const known = changes.find(set, key);
	checkRowFree(changes, set, key);
	if (known && known.state !== "draft") changes.join(known.group, group);
	const before = based.before ?? base.get(set, key) ?? known?.before;
	const gone = withChildren(data, set, key)
		.flatMap(([s, k]) => [changes.find(s, k), ...changes.uploads(s, k)]).filter(Boolean);
	const inside = known ? changes.inside(known) : [];
	const saving = changes.saving(set, key);
	changes.remove([...known ? [known] : [], ...saving ? [saving] : [], ...gone, ...inside]);
	if (known?.kind === "create") return;
	const parent = known?.parent ?? based.parent;
	insert(changes, { group: known?.group ?? group, kind: "delete", set, key, body: {},
		etag: known?.etag ?? before.row["@odata.etag"], before, state: "pending", ...parent && { parent } });
}

/** Adds a new row, and the new rows inside it. @returns {object} the row */
export function create(data, changes, set, given, group, parent) {
	const { keys, properties, computed, joins, draft: actions } = data.info(set);
	const { fields, nested } = fieldsOf(data, set, given);
	const empty = (p) => (properties[p].startsWith("Collection(") ? [] : null);
	/** @type {Record<string, any>} */
	const row = { ...Object.fromEntries(Object.keys(properties).map((p) => [p, empty(p)])), ...fields };
	let state = /** @type {Change["state"]} */ ("pending");
	if (isDraftSet(data.info(set))) {
		// new records are drafts, unless the app says otherwise
		if (parent || actions) row.IsActiveEntity ??= parent?.row.IsActiveEntity ?? false;
		Object.assign(row, { HasActiveEntity: false, HasDraftEntity: false });
		if (!parent && row.IsActiveEntity === false) {
			if (!canDraft(data.info(set))) throw unsupported(`a new draft of ${set}`);
			state = "draft";
			group = -changes.nextId; // no other change may join it
		}
	}
	if (parent) {
		for (const [own, other] of data.info(parent.set).joins[parent.nav] ?? []) row[other] = parent.row[own];
		// a new row in a new row: they can only be sent together
		const maker = changes.find(parent.set, parent.key);
		if (maker?.state === "draft") {
			({ state, group } = maker);
		} else if (maker?.kind === "create") {
			changes.join(maker.group, group);
			group = maker.group;
		}
	}
	const id = changes.nextId;
	for (const key of keys) {
		if (row[key] != null) continue;
		if (properties[key] === "Edm.Guid") {
			row[key] = guid();
			if (!computed.includes(key)) fields[key] = row[key]; // the server takes it, so a repeated POST is noticed
		} else if (NUMBER_KEYS.test(properties[key])) {
			row[key] = properties[key] === "Edm.Int32" ? FIRST_NUMBER - id : String(FIRST_NUMBER - id);
		} else if (properties[key] === "Edm.String") row[key] = `$new-${id}`;
		else throw unsupported(`a new ${set} without its ${key}`);
	}
	const key = data.keyOf(set, row);
	if (data.get(set, key)) throw new ODataError(409, `${set} ${key} exists already`);
	changes.list.push({ id, group, kind: "create", set, key, body: fields, row, state,
		...parent ? { parent: { set: parent.set, key: parent.key, nav: parent.nav } } : {} });
	for (const [nav, children] of Object.entries(nested)) {
		const target = data.navigation(set, nav).set;
		if (!joins[nav] && children.length) throw unsupported(`creating ${set} with ${nav}: nothing connects them`);
		for (const child of children) create(data, changes, target, child, group, { set, key, row, nav });
	}
	return row;
}
