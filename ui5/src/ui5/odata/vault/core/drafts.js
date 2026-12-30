// Drafts on the device: Edit copies a saved record with everything in it, the app changes the copy, and saving turns
// the differences into ordinary changes of the saved record. A draft's rows are changes of the kind "create" with
// the state "draft".
sap.ui.define([
	"./temporaryKeys", "./errors", "./media", "./rows", "./saved"
], (TemporaryKeys, Errors, Media, Rows, Saved) => {
	"use strict";

	const { isTemporary } = TemporaryKeys;
	const { ODataError, refused, unsupported } = Errors;
	const { filesOf } = Media;
	const { checkNoDraft, checkRowFree, createRow, removeRow, updateRow } = Rows;
	const { keyAs, partsOf, rowsOf } = Saved;

	const text = (value) => JSON.stringify(value ?? null);

	/**
	 * What a request to an action of the draft wants: "Orders(...)/Service.draftEdit".
	 * @param {any} data
	 * @param {any[]} steps
	 * @returns {{ set: string, does: string } | null}
	 */
	function draftAction(data, [first, action, ...rest]) {
		const actions = data.meta.sets[first?.name]?.draft;
		if (!actions || !first.key || !action || rest.length) return null;
		const does = Object.keys(actions).find((k) => actions[k] === action.name);
		return does ? { set: first.name, does } : null;
	}

	// ---------- edit ----------

	/**
	 * Edit: a copy of the record as the app sees it, with its items.
	 * @param {Work} work
	 * @param {boolean} [keeps]  the action's PreserveChanges; false: a new copy in place of the one there is
	 * @returns {string} the draft's key
	 */
	function edit(work, set, row, keeps = true) {
		const { data, changes } = work, saved = { set, key: data.keyOf(set, row) }, key = keyAs(data, saved, false);
		checkEditable(work, saved, row);
		const known = changes.find(set, key), isLocal = known?.state === "draft";
		if (isLocal && keeps) throw refused("A draft for this record exists already on this device");
		if (isLocal) changes.remove(changes.list.filter((c) => c.group === known.group));
		else {
			checkNoDraft(work, set, row);
			if (data.get(set, key) || row.HasDraftEntity) {
				throw new ODataError(409, "A draft for this record exists already on the server");
			}
		}
		copyToDraft(work, saved, { group: -changes.nextId }); // no other change may join it
		return key;
	}

	function checkEditable({ data, changes }, saved, row) {
		if (row.IsActiveEntity === false) throw new ODataError(400, "It is a draft already");
		if (data.info(saved.set).keys.some((k) => isTemporary(row[k]))) {
			throw refused("The server has not given this new record its key yet. Sync first, then edit it.");
		}
		checkRowFree(changes, saved);
	}

	function copyToDraft(work, { set, key: savedKey }, { group, parent = null }) {
		const { data, base, changes } = work, { row: saved, links } = data.get(set, savedKey);
		const files = Object.fromEntries(filesOf(data.info(set)).map((f) => [f, data.medium(set, saved, f)]));
		const row = { ...saved, ...files };
		const draft = { ...row, IsActiveEntity: false, HasActiveEntity: true, HasDraftEntity: false };
		delete draft["@odata.etag"];
		if ("DraftMessages" in data.info(set).properties) draft.DraftMessages = [];
		const before = base.get(set, savedKey) ?? undefined, key = keyAs(data, { set, key: savedKey }, false);
		const children = partsOf(data, set).flatMap((nav) => {
			const target = data.navigation(set, nav).set;
			return data.related(set, saved, nav).map((child) => {
				const childKey = data.keyOf(target, child);
				return { nav, set: target, key: childKey, row: child, before: base.get(target, childKey) ?? undefined };
			});
		});
		changes.insert({ group, kind: "create", set, key, body: {}, row: draft, state: "draft", ...parent && { parent },
			origin: { row, links, etag: before?.row["@odata.etag"], before, children } });
		for (const child of children) copyToDraft(work, child, { group, parent: { set, key, nav: child.nav } });
	}

	// ---------- save ----------

	/**
	 * Save: the draft becomes the saved record, and its differences are changes to be sent.
	 * @param {Work} work
	 * @returns {{ key: string, isNew: boolean }}
	 */
	function activate(work, set, row) {
		const { data, changes } = work, root = /** @type {Change} */ (changes.find(set, data.keyOf(set, row)));
		const rows = changes.list.filter((c) => c.group === root.group), key = keyAs(data, root, true);
		if (root.origin) {
			changes.remove(rows);
			saveRow(work, rows, root, null);
		} else {
			root.deep = true;
			for (const c of rows) activateNew(work, c);
		}
		return { key, isNew: !root.origin };
	}

	function activateNew({ data, group }, change) {
		const { parent } = change;
		Object.assign(change, {
			state: "pending", group, key: keyAs(data, change, true), body: { ...change.body, IsActiveEntity: true },
			row: { ...change.row, IsActiveEntity: true, HasActiveEntity: false, HasDraftEntity: false }
		});
		if (parent) change.parent = { ...parent, key: keyAs(data, parent, true) };
	}

	const partsIn = (rows, { set, key }) => rows.filter(({ parent }) => parent?.set === set && parent.key === key);

	/** A new item with its own new items, as an app would create it */
	function bodyOf(rows, change) {
		const body = { ...change.body, IsActiveEntity: true };
		for (const part of partsIn(rows, change)) (body[part.parent.nav] ??= []).push(bodyOf(rows, part));
		return body;
	}

	function differencesOf(data, { set, body, origin }) {
		const { properties } = data.info(set);
		// a file that is not on the device is not the same as none
		const isUnknown = (field) => origin.row[field] === undefined && properties[field] === "Edm.Stream";
		const isDifferent = ([field, value]) => isUnknown(field) || text(value) !== text(origin.row[field]);
		return Object.fromEntries(Object.entries(body).filter(isDifferent));
	}

	/** @returns {boolean}  whether anything in it is different */
	function saveRow(work, rows, draft, parent) {
		const { data } = work, { set, origin } = draft, saved = { set, key: keyAs(data, draft, true) };
		const fields = differencesOf(data, draft), parts = partsIn(rows, draft);
		const [copied, added] = [parts.filter((p) => p.origin), parts.filter((p) => !p.origin)];
		const isStillThere = (child) => copied.some((p) => p.set === child.set && keyAs(data, p, true) === child.key);
		const removed = origin.children.filter((child) => !isStillThere(child));

		const isPartChanged = copied.map((p) => saveRow(work, rows, p, { ...saved, nav: p.parent.nav })).includes(true);
		for (const { nav, before, ...id } of removed) removeRow(work, id, { before, parent: { ...saved, nav } });
		for (const part of added) {
			createRow(work, part.set, bodyOf(rows, part), { ...saved, row: origin.row, nav: part.parent.nav });
		}
		if (!isPartChanged && !removed.length && !added.length && !Object.keys(fields).length) return false;

		// also without a field of its own: the way to what changed inside it
		const change = updateRow(work, saved, fields, { ...origin, parent });
		if (!parent && change.kind === "update") change.deep = true;
		return true;
	}

	/**
	 * Save, for a draft that is on the server: the service's action goes there after the draft's other changes.
	 * @param {Work} work
	 * @param {string} action  its name in the app's request
	 * @returns {{ key: string, isNew: boolean }}
	 */
	function saveOnServer({ data, base, changes }, set, row, action) {
		const key = data.keyOf(set, row), stored = base.get(set, key);
		if (!stored) throw unsupported("saving this draft"); // made on the device, but not as a draft
		const rows = new Map([...rowsOf(base, set, stored.row), ...rowsOf(data, set, row)].map((r) => [r.join("|"), r]));
		changes.remove([changes.saving(set, key)]); // the service had refused it
		changes.insert({ group: -changes.nextId, // no other change may join it
			kind: "activate", set, key, body: {}, action, rows: [...rows.values()], state: "pending" });
		return { key: keyAs(data, { set, key }, true), isNew: !row.HasActiveEntity };
	}

	return { draftAction, edit, activate, saveOnServer };
});
