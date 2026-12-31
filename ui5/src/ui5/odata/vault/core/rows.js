// Rows are created, changed and deleted on the device.
sap.ui.define([
	"./temporaryKeys", "./errors", "./metadata", "./overlay", "./saved"
], (TemporaryKeys, Errors, Metadata, Overlay, Saved) => {
	"use strict";

	const { temporaryKey } = TemporaryKeys;
	const { ODataError, refused, unsupported } = Errors;
	const { isDraftSet, isInside } = Metadata;
	const { fileFields, withChildren } = Overlay;
	const { keyAs } = Saved;

	/**
	 * @typedef {{ set: string, key: string }} RowId
	 *
	 * @typedef {object} Based  what a change is based on, if that is not the stored row
	 * @property {string} [etag]
	 * @property {StoredRow} [before]
	 * @property {Change["parent"] | null} [parent]
	 */

	const TEMPORARY_KEYS = /^Edm\.(?:Int32|Int64|Decimal|String)$/;

	/**
	 * Whether drafts can be made on the device. Services with a discard action of their own (RAP) may want each step of
	 * the draft.
	 */
	const canDraft = ({ draft }) => !!draft?.activate && !draft.discard;

	function guid() {
		const b = crypto.getRandomValues(new Uint8Array(16));
		b[6] = b[6] & 0x0f | 0x40;
		b[8] = b[8] & 0x3f | 0x80;
		const hex = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
		return hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
	}

	/** A change that may have reached the server must not be changed any more @param {Change | null | undefined} change */
	function checkFree(change) {
		if (change?.state !== "sending" && change?.state !== "unclear") return;
		throw refused("The connection broke while this was being sent. Sync first, then change it.");
	}

	/** The same for all changes of a row: an upload gives it a new version too */
	function checkRowFree(changes, { set, key }) {
		for (const change of [changes.find(set, key), ...changes.uploads(set, key)]) checkFree(change);
	}

	/** A saved record that has a draft on the device is only changed through that */
	function checkNoDraft({ data, changes }, set, row) {
		if (!isDraftSet(data.info(set)) || !row.IsActiveEntity) return;
		const key = keyAs(data, { set, key: data.keyOf(set, row) }, false), saving = changes.saving(set, key);
		if (saving && saving.state !== "rejected") {
			throw refused("Its draft was saved and is not sent yet. Sync first, then change it.");
		}
		if (changes.find(set, key)?.state === "draft") throw refused("This record is being edited: save or discard the draft first");
	}

	/** The app's fields, checked; its nested rows apart */
	function fieldsOf(data, set, body) {
		const { properties, navigation } = data.info(set);
		const names = Object.keys(body), wrong = names.find((n) => !(n in properties) && !(n in navigation) && !n.includes("@"));
		const link = names.find((n) => n.includes("@odata.bind"));
		if (wrong) throw new ODataError(400, `${set} has no property "${wrong}"`);
		if (link) throw unsupported(link);
		for (const name of names) {
			if (name in navigation && !Array.isArray(body[name])) throw unsupported(`creating ${set}/${name} together with ${set}`);
			if (properties[name] === "Edm.Stream" && typeof body[name] === "string") throw unsupported(`uploading ${set}/${name}`);
		}
		const pick = (names_, from) => Object.fromEntries(names_.filter((n) => n in from).map((n) => [n, body[n]]));
		return { fields: pick(names, properties), nested: pick(names, navigation) };
	}

	// ---------- change and delete ----------

	/** @param {Work} work @param {RowId} id @param {Based} [based] @returns {Change} */
	function updateRow({ base, changes, group }, { set, key }, fields, based = {}) {
		const known = changes.find(set, key);
		checkRowFree(changes, { set, key });
		changes.remove(changes.uploads(set, key).filter((c) => c.field in fields)); // the file is another one now
		if (known) return changeAgain(changes, known, { fields, group, parent: based.parent });
		const before = based.before ?? base.get(set, key), { parent } = based;
		return changes.insert({ group, kind: "update", set, key, body: fields, etag: based.etag ?? before.row["@odata.etag"],
			before, state: "pending", ...parent && { parent } });
	}

	function changeAgain(changes, known, { fields, group, parent }) {
		Object.assign(known.body, fields);
		if (known.row) Object.assign(known.row, fields);
		if (parent) known.parent ??= parent;
		if (known.state === "draft") return known;
		changes.join(known.group, group);
		// corrected: the whole group may go again
		for (const c of changes.list) if (c.group === known.group && c.state === "rejected") c.state = "pending";
		return known;
	}

	/** Takes back all changes of a row and of what is inside it @param {Work} work @param {RowId} id */
	function forget({ data, changes }, { set, key }) {
		const known = changes.find(set, key);
		const inside = withChildren(data, set, key).flatMap((id) => [changes.find(...id), ...changes.uploads(...id)]);
		changes.remove([known, changes.saving(set, key), ...inside, ...known ? changes.inside(known) : []]);
	}

	/**
	 * Deletes a row and what is inside it: a new one is just forgotten.
	 * @param {Work} work
	 * @param {RowId} id
	 * @param {Based} [based]
	 */
	function removeRow(work, { set, key }, based = {}) {
		const { changes, group } = work;
		const known = changes.find(set, key);
		checkRowFree(changes, { set, key });
		if (known && known.state !== "draft") changes.join(known.group, group);
		forget(work, { set, key });
		if (known?.kind === "create") return;
		changes.insert({ ...basisOf(work, { set, key }, known, based), kind: "delete", set, key, body: {}, state: "pending" });
	}

	/** What a delete goes with, and is based on: what an earlier change of the row was */
	function basisOf({ base, group }, { set, key }, known, based) {
		const { before = base.get(set, key) ?? known?.before } = based;
		const { group: own = group, parent = based.parent, etag = before?.row["@odata.etag"] } = known ?? {};
		return { group: own, etag, before, ...parent && { parent } };
	}

	/** An image or file for a row, or none. In a draft on the device it goes with the draft, else on its own */
	function upload(work, { set, key }, field, medium) {
		const { data, base, changes } = work, known = changes.find(set, key);
		if (known?.state === "draft") {
			updateRow(work, { set, key }, fileFields(data, set, field, medium));
			return;
		}
		const last = changes.uploads(set, key).find((c) => c.field === field);
		checkFree(known);
		checkFree(last);
		if (last) {
			Object.assign(last, { medium, state: last.state === "rejected" ? "pending" : last.state });
			return;
		}
		const before = base.get(set, key) ?? undefined;
		changes.insert({ group: -changes.nextId, kind: "upload", set, key, field, medium, body: {},
			etag: before?.row["@odata.etag"], before, state: "pending" });
	}

	// ---------- create ----------

	function emptyRow({ properties }) {
		return Object.fromEntries(Object.entries(properties)
			.map(([name, type]) => [name, type.startsWith("Collection(") ? [] : null]));
	}

	/** New records are drafts, unless the app says otherwise */
	function setDraftFields(data, set, row, parent) {
		if (!isDraftSet(data.info(set))) return;
		if (parent || data.info(set).draft) row.IsActiveEntity ??= parent?.row.IsActiveEntity ?? false;
		Object.assign(row, { HasActiveEntity: false, HasDraftEntity: false });
	}

	/** With what a new row is sent, and when @returns {{ group: number, state: Change["state"] }} */
	function placeOf({ data, changes, group }, set, row, parent) {
		const maker = parent && changes.find(parent.set, parent.key);
		if (maker?.state === "draft") return { group: maker.group, state: "draft" };
		if (maker?.kind === "create") {
			changes.join(maker.group, group); // a new row in a new row: they can only be sent together
			return { group: maker.group, state: "pending" };
		}
		if (parent || !isDraftSet(data.info(set)) || row.IsActiveEntity !== false) return { group, state: "pending" };
		if (!canDraft(data.info(set))) throw unsupported(`a new draft of ${set}`);
		return { group: -changes.nextId, state: "draft" }; // no other change may join it
	}

	/** The fields by which a row belongs to its parent */
	const referencesTo = (data, { set, nav, row }) => Object.fromEntries(
		(data.info(set).joins[nav] ?? []).map(([own, other]) => [other, row[own]]));

	/** Whether the rows of a list are parts of its row. If the service names no parts at all, any may be one */
	function isPart(data, { set, nav }) {
		const { sets } = data.meta;
		return isInside(sets, set, nav) || !data.info(set).joins[nav]
			|| !Object.values(sets).some(({ cascade }) => cascade.length);
	}

	/** Makes the keys the app did not give. @returns {object} those that are sent: a repeated POST is noticed by them */
	function addKeys(data, set, row, id) {
		const { keys, properties, computed } = data.info(set), sent = {};
		for (const key of keys.filter((k) => row[k] == null)) {
			if (properties[key] === "Edm.Guid") {
				row[key] = guid();
				if (!computed.includes(key)) sent[key] = row[key];
			} else if (TEMPORARY_KEYS.test(properties[key])) row[key] = temporaryKey(properties[key], id);
			else throw unsupported(`a new ${set} without its ${key}`);
		}
		return sent;
	}

	/**
	 * Adds a new row, and the new rows inside it.
	 * @param {Work} work
	 * @param {string} set
	 * @param {Record<string, any>} given
	 * @param {{ set: string, key: string, row: Record<string, any>, nav: string } | null} [parent]
	 * @returns {Record<string, any>} the row
	 */
	function createRow(work, set, given, parent = null) {
		// a service takes only its parts together with a new row
		if (parent && !isPart(work.data, parent)) {
			return createRow(work, set, { ...given, ...referencesTo(work.data, parent) });
		}
		const { data, changes } = work, { fields, nested } = fieldsOf(data, set, given);
		/** @type {Record<string, any>} */
		const row = { ...emptyRow(data.info(set)), ...fields };
		setDraftFields(data, set, row, parent);
		const place = placeOf(work, set, row, parent);
		if (parent) Object.assign(row, referencesTo(data, parent));
		Object.assign(fields, addKeys(data, set, row, changes.nextId));
		const key = data.keyOf(set, row);
		if (data.get(set, key)) throw new ODataError(409, `${set} ${key} exists already`);
		changes.insert({ ...place, kind: "create", set, key, body: fields, row,
			...parent && { parent: { set: parent.set, key: parent.key, nav: parent.nav } } });
		createNested(work, { set, key, row }, nested);
		return row;
	}

	function createNested(work, { set, key, row }, nested) {
		const { data } = work;
		for (const [nav, children] of Object.entries(nested).filter(([, list]) => list.length)) {
			if (!data.info(set).joins[nav]) throw unsupported(`creating ${set} with ${nav}: nothing connects them`);
			if (!isPart(data, { set, nav })) throw unsupported(`creating ${set} with ${nav}: no part of it`);
			for (const child of children) createRow(work, data.navigation(set, nav).set, child, { set, key, row, nav });
		}
	}

	return { canDraft, checkRowFree, checkNoDraft, fieldsOf, updateRow, removeRow, upload, createRow };
});
