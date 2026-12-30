// Drafts on the device: Edit copies a saved record with everything in it, the app changes the copy, and saving turns
// the differences into ordinary changes of the saved record. Until then nothing is sent.
//
// A draft's rows are changes of the kind "create" with the state "draft": write() changes them like other new rows.

import { isDraftSet } from "../record/metadata.js";
import { checkFree, create, insert, isTemporary, removeRow, updateRow } from "./changes.js";
import { ODataError, unsupported } from "./errors.js";

/** @typedef {import("./changes.js").Change} Change */

const text = (value) => JSON.stringify(value ?? null);
/** The same record's saved row, or its draft */
const keyAs = (data, set, row, active) => data.keyOf(set, { ...row, IsActiveEntity: active });

const refused = (message) => {
	const error = new ODataError(409, message);
	error.final = true; // the server does not know the device's draft
	return error;
};

/** The navigations to rows that belong to a record and its drafts: its items */
const partsOf = (data, set) => data.info(set).cascade.filter((nav) => {
	const target = data.meta.sets[data.info(set).navigation[nav].set];
	return target && isDraftSet(target);
});

/**
 * Whether drafts can be made on the device: the server must take the saved record directly. CAP does; services with a
 * discard action of their own (RAP) may want each step of the draft.
 */
export const canDraft = ({ draft }) => !!draft?.activate && !draft.discard;

/**
 * What a request to an action of the draft wants: "Orders(...)/Service.draftEdit".
 * @returns {{ set: string, does: string } | null}
 */
export function draftAction(data, steps) {
	const [first, action] = steps, info = data.meta.sets[first?.name];
	if (steps.length !== 2 || !first.key || !info?.draft || !action.name.includes(".")) return null;
	const name = action.name.slice(action.name.lastIndexOf(".") + 1);
	const does = Object.keys(info.draft).find((k) => info.draft[k] === name);
	return does ? { set: first.name, does } : null;
}

/**
 * Edit: a copy of the record as the app sees it, with its items.
 * @param {boolean} [keeps]  the action's PreserveChanges; false: a new copy in place of the one there is
 * @returns {string} the draft's key
 */
export function edit(data, base, changes, set, row, keeps = true) {
	if (row.IsActiveEntity === false) throw new ODataError(400, "It is a draft already");
	if (data.info(set).keys.some((k) => isTemporary(row[k]))) {
		throw refused("The server has not given this new record its key yet. Sync first, then edit it.");
	}
	checkFree(changes.find(set, data.keyOf(set, row)));
	const key = keyAs(data, set, row, false), old = changes.find(set, key);
	if (old && keeps) throw refused("A draft for this record exists already on this device");
	if (old) changes.remove(changes.list.filter((c) => c.group === old.group));
	else if (data.get(set, key) || row.HasDraftEntity) {
		throw new ODataError(409, "A draft for this record exists already on the server");
	}
	const group = -changes.nextId; // no other change may join it
	const copy = (from, saved, parent) => {
		const savedKey = data.keyOf(from, saved), own = keyAs(data, from, saved, false);
		const draft = { ...saved, IsActiveEntity: false, HasActiveEntity: true, HasDraftEntity: false };
		delete draft["@odata.etag"];
		if ("DraftMessages" in data.info(from).properties) draft.DraftMessages = [];
		const before = base.get(from, savedKey) ?? undefined, children = [];
		insert(changes, {
			group, kind: "create", set: from, key: own, body: {}, row: draft, state: "draft", ...parent && { parent },
			origin: { row: saved, links: data.get(from, savedKey).links, etag: before?.row["@odata.etag"], before, children }
		});
		for (const nav of partsOf(data, from)) {
			const target = data.navigation(from, nav).set;
			for (const child of data.related(from, saved, nav)) {
				const childKey = data.keyOf(target, child);
				children.push({ nav, set: target, key: childKey, row: child, before: base.get(target, childKey) });
				copy(target, child, { set: from, key: own, nav });
			}
		}
	};
	copy(set, row, null);
	return key;
}

/**
 * Save: the draft becomes the saved record, and its differences are changes to be sent.
 * @returns {{ key: string, isNew: boolean }}
 */
export function activate(data, base, changes, set, row, group) {
	const root = changes.find(set, data.keyOf(set, row));
	if (root?.state !== "draft") throw unsupported("saving a draft that was started on the server");
	const rows = changes.list.filter((c) => c.group === root.group);
	const key = keyAs(data, set, row, true);
	if (!root.origin) {
		for (const c of rows) {
			c.row = { ...c.row, IsActiveEntity: true, HasActiveEntity: false, HasDraftEntity: false };
			c.body = { ...c.body, IsActiveEntity: true };
			c.key = data.keyOf(c.set, c.row);
			if (c.parent) c.parent = { ...c.parent, key: savedKey(data, c.parent) };
			Object.assign(c, { state: "pending", group });
		}
		return { key, isNew: true };
	}
	changes.remove(rows);
	const partsIn = (c) => rows.filter((r) => r.parent?.set === c.set && r.parent.key === c.key);
	/** A new item with its own new items, as an app would create it */
	const bodyOf = (c) => {
		const body = { ...c.body, IsActiveEntity: true };
		for (const part of partsIn(c)) (body[part.parent.nav] ??= []).push(bodyOf(part));
		return body;
	};
	/** @returns {boolean}  whether anything in it is different */
	const save = (c, parent) => {
		const { origin } = c, own = keyAs(data, c.set, c.row, true), parts = partsIn(c);
		const fields = Object.fromEntries(Object.entries(c.body).filter(([f, v]) => text(v) !== text(origin.row[f])));
		let isChanged = Object.keys(fields).length > 0;
		for (const part of parts.filter((p) => p.origin)) {
			isChanged = save(part, { set: c.set, key: own, nav: part.parent.nav }) || isChanged;
		}
		for (const { nav, set: target, key: gone, before, row: old } of origin.children) {
			if (parts.some((p) => p.set === target && p.key === keyAs(data, target, old, false))) continue;
			removeRow(data, base, changes, target, gone, group, { before, parent: { set: c.set, key: own, nav } });
			isChanged = true;
		}
		for (const part of parts.filter((p) => !p.origin)) {
			const owner = { set: c.set, key: own, row: origin.row, nav: part.parent.nav };
			create(data, changes, part.set, bodyOf(part), group, owner);
			isChanged = true;
		}
		// also without a field of its own: the way to what changed inside it
		if (isChanged) {
			const change = updateRow(base, changes, c.set, own, fields, group, { ...origin, parent });
			if (!parent && change.kind === "update") change.deep = true;
		}
		return isChanged;
	};
	save(root, null);
	return { key, isNew: false };
}

/** The key of the saved row for a draft's key */
function savedKey(data, { set, key }) {
	const values = JSON.parse(key);
	values[data.info(set).keys.indexOf("IsActiveEntity")] = true;
	return JSON.stringify(values);
}
