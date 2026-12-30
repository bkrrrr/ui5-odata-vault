// A draft and its saved record: the same row twice, with another IsActiveEntity.
sap.ui.define(["./media", "./metadata"], (Media, Metadata) => {
	"use strict";

	const { filesOf } = Media;
	const { isDraftSet } = Metadata;

	const TO_OTHERS = new Set(["SiblingEntity", "DraftAdministrativeData"]);

	/** The navigations to rows that belong to a record and its drafts: its items */
	const partsOf = (data, set) => data.info(set).cascade.filter((nav) => {
		const target = data.meta.sets[data.info(set).navigation[nav].set];
		return target && isDraftSet(target);
	});

	/** The key of a record's saved row or of its draft @param {boolean} isActive */
	function keyAs(data, { set, key }, isActive) {
		const values = JSON.parse(key), at = data.info(set).keys.indexOf("IsActiveEntity");
		if (at >= 0) values[at] = isActive;
		return JSON.stringify(values);
	}

	/** A record's row and those of its items: [set, key][] */
	function rowsOf(data, set, row) {
		return [[set, data.keyOf(set, row)], ...partsOf(data, set).flatMap((nav) => data.related(set, row, nav)
			.flatMap((part) => rowsOf(data, data.navigation(set, nav).set, part)))];
	}

	/** Saves a draft's items. @returns {string[]} the keys of the saved ones */
	function applyParts(data, { set, draft, known }, nav) {
		const target = data.navigation(set, nav).set;
		const keys = data.related(set, draft.row, nav).map((row) => data.keyOf(target, row));
		const saved = keys.map((key) => keyAs(data, { set: target, key }, true));
		const before = known ? data.related(set, known.row, nav) : [];
		const removed = before.filter((row) => !saved.includes(data.keyOf(target, row)));
		for (const [s, k] of removed.flatMap((row) => rowsOf(data, target, row))) data.remove(s, k);
		for (const key of keys) applySaved(data, target, key);
		return saved;
	}

	function savedRow(data, { set, draft, known }) {
		const row = { ...draft.row, IsActiveEntity: true, HasActiveEntity: false, HasDraftEntity: false };
		const etag = known?.row["@odata.etag"];
		delete row["@odata.etag"];
		for (const field of filesOf(data.info(set))) row[field] = data.medium(set, draft.row, field);
		return { ...row, ...etag && { "@odata.etag": etag } };
	}

	/** What saving a draft does to the stored rows: they take the place of the saved ones */
	function applySaved(data, set, key) {
		const draft = data.get(set, key);
		if (!draft) return;
		const saved = keyAs(data, { set, key }, true), known = data.get(set, saved), record = { set, draft, known };
		const links = Object.fromEntries(Object.entries(draft.links).filter(([nav]) => !TO_OTHERS.has(nav)));
		for (const nav of partsOf(data, set)) links[nav] = applyParts(data, record, nav);
		const row = savedRow(data, record);
		data.media.delete(`${set}|${saved}`);
		data.remove(set, key);
		data.put(set, saved, { row, links, from: known?.from ?? draft.from });
	}

	return { partsOf, keyAs, rowsOf, applySaved };
});
