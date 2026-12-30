// Changes made while offline: what the app's POST, PATCH and DELETE do to the local data, and the list of
// them that is sent later. What the server sent stays as it is; the changes are laid over it.

import { answer, entityAnswer, locate, parseUrl } from "./engine.js";
import { ODataError, notStored, unsupported } from "./errors.js";

/**
 * @typedef {object} Change
 * @property {number} id  their order
 * @property {number} group  changes with the same number are sent together: all of them or none
 * @property {"create" | "update" | "delete"} kind
 * @property {string} set
 * @property {string} key  the row's key, as Data has it
 * @property {Record<string, any>} body  what is sent: the fields the app set
 * @property {Record<string, any>} [row]  create: the whole row as it is shown
 * @property {{ set: string, key: string, nav: string }} [parent]  create: made in the list of another row
 * @property {string} [etag]  the version it was based on
 * @property {import("./Data.js").StoredRow} [before]  the row it was based on
 * @property {"pending" | "sending" | "conflict" | "rejected" | "unclear"} state
 * @property {string} [message]  why the server did not take it
 * @property {object | null} [server]  conflict: the server's row now, null when it was deleted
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
		return new Changes(structuredClone(this.list));
	}

	get nextId() {
		return Math.max(0, ...this.list.map((c) => c.id)) + 1;
	}

	find(set, key) {
		return this.list.find((c) => c.set === set && c.key === key) ?? null;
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
				const { navigation } = data.info(c.set);
				const lists = Object.keys(navigation).filter((n) => navigation[n].many);
				const links = Object.fromEntries(lists.map((n) => [n, []]));
				data.put(c.set, c.key, { row: c.row, links, from: [] });
				const owner = c.parent && data.get(c.parent.set, c.parent.key);
				if (owner?.links[c.parent.nav]) {
					const list = [...owner.links[c.parent.nav], c.key];
					data.put(c.parent.set, c.parent.key, { ...owner, links: { ...owner.links, [c.parent.nav]: list } });
				}
				continue;
			}
			const stored = data.get(c.set, c.key) ?? c.before;
			if (c.kind === "update") {
				const row = { ...stored.row, ...c.body };
				data.put(c.set, c.key, { ...stored, row, links: data.linksAfter(c.set, stored, row) });
			} else for (const [set, key] of withChildren(data, c.set, c.key)) data.remove(set, key);
		}
		return data;
	}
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
		} else if (properties[name] === "Edm.Stream" && value !== null) throw unsupported(`uploading ${set}/${name}`);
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
 * @param {{ method: string, url: string, body: string | null }} request  url: relative to the service root
 * @param {number} group
 * @param {boolean} anySet  also create in entity sets that were never fetched
 * @returns {import("./engine.js").Answer}
 */
export function write(base, changes, { method, url, body }, group, anySet) {
	const data = changes.over(base);
	const { path, steps, options } = parseUrl(url);
	const { set, rows, single, parent, rest } = locate(data, steps, path);
	if (rest.length) throw unsupported(`${method} ${path}`);
	const given = body ? JSON.parse(body) : {};

	if (method === "POST") {
		if (single) throw unsupported(`${method} ${path}`);
		if (!anySet && !parent && !data.fetched.has(set)) throw notStored(`the list ${set}`);
		const owner = parent && { ...parent, key: data.keyOf(parent.set, parent.row) };
		const row = create(data, changes, set, given, group, owner);
		const view = changes.over(base);
		try {
			return entityAnswer(view, set, row, options, 201);
		} catch (error) {
			if (!(error instanceof ODataError) || !options.$expand) throw error;
			// an $expand to rows that are not on the device: the new row alone
			return entityAnswer(view, set, row, { $select: options.$select ?? "*" }, 201);
		}
	}
	if (!single) throw unsupported(`${method} ${path}`);
	if (!rows.length) throw new ODataError(404, `"${path}" does not exist`);
	const key = data.keyOf(set, rows[0]);
	const known = changes.find(set, key);
	if (known) {
		if (known.state === "sending" || known.state === "unclear") {
			const error = new ODataError(409, "The connection broke while this was being sent. Sync first, then change it.");
			error.final = true; // the server may have it, or get it later
			throw error;
		}
		changes.join(known.group, group);
	}
	const before = base.get(set, key) ?? known?.before;

	if (method === "PATCH") {
		const { keys } = data.info(set);
		const { fields, nested } = fieldsOf(data, set, given);
		if (Object.keys(nested).length) throw unsupported(`${set} with nested rows in a PATCH`);
		for (const k of keys) delete fields[k];
		if (known) {
			Object.assign(known.body, fields);
			if (known.row) Object.assign(known.row, fields);
			// corrected: the whole group may go again
			for (const c of changes.list) if (c.group === known.group && c.state === "rejected") c.state = "pending";
		} else {
			changes.list.push({ id: changes.nextId, group, kind: "update", set, key, body: fields,
				etag: before.row["@odata.etag"], before, state: "pending" });
		}
		const view = changes.over(base);
		return entityAnswer(view, set, view.get(set, key).row, { $select: options.$select ?? "*" });
	}
	if (method !== "DELETE") throw unsupported(`${method} ${path}`);
	const gone = withChildren(data, set, key).map(([s, k]) => changes.find(s, k)).filter(Boolean);
	const inside = known ? changes.inside(known) : [];
	changes.remove([...gone, ...inside]);
	if (known?.kind !== "create") {
		changes.list.push({ id: changes.nextId, group: known?.group ?? group, kind: "delete", set, key, body: {},
			etag: known?.etag ?? before.row["@odata.etag"], before, state: "pending" });
	}
	return answer(204, null);
}

/** Adds a new row, and the new rows inside it. @returns {object} the row */
function create(data, changes, set, given, group, parent) {
	const { keys, properties, computed, joins } = data.info(set);
	const { fields, nested } = fieldsOf(data, set, given);
	const row = { ...Object.fromEntries(Object.keys(properties).map((p) => [p, null])), ...fields };
	if (parent) {
		for (const [own, other] of data.info(parent.set).joins[parent.nav] ?? []) row[other] = parent.row[own];
		// a new row in a new row: they can only be sent together
		const maker = changes.find(parent.set, parent.key);
		if (maker?.kind === "create") {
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
	changes.list.push({ id, group, kind: "create", set, key, body: fields, row, state: "pending",
		...parent ? { parent: { set: parent.set, key: parent.key, nav: parent.nav } } : {} });
	for (const [nav, children] of Object.entries(nested)) {
		const target = data.navigation(set, nav).set;
		if (!joins[nav] && children.length) throw unsupported(`creating ${set} with ${nav}: nothing connects them`);
		for (const child of children) create(data, changes, target, child, group, { set, key, row, nav });
	}
	return row;
}
