// The stored rows with the changes laid over them: what the app sees.
sap.ui.define(["./errors", "./metadata", "./saved"], (Errors, Metadata, Saved) => {
	"use strict";

	const { ODataError } = Errors;
	const { isInside } = Metadata;
	const { applySaved, keyAs } = Saved;

	const DRAFT_FIELDS = ["IsActiveEntity", "HasActiveEntity", "HasDraftEntity", "DraftMessages"];

	/** What an upload changes in its row: the server also keeps the content type, where the service has a field for it */
	function fileFields(data, set, field, medium) {
		const typeField = data.info(set).mediaTypes[field];
		return { [field]: medium, ...medium && typeField ? { [typeField]: medium.type } : {} };
	}

	/** The keys of the rows a new one's navigation leads to; null: only the server knows */
	function linkOfNew(data, { set, origin }, nav) {
		const { navigation, joins } = data.info(set);
		const isOwn = joins[nav] || isInside(data.meta.sets, set, nav);
		if (isOwn) return navigation[nav].many ? [] : undefined; // its items follow
		if (origin && nav in origin.links) return origin.links[nav]; // a draft has those of its saved row
		return navigation[nav].many ? null : undefined;
	}

	function linksOfNew(data, change) {
		const { set, row, origin } = change;
		const links = Object.fromEntries(Object.keys(data.info(set).navigation)
			.filter((nav) => nav !== "SiblingEntity" && nav !== "DraftAdministrativeData")
			.map((nav) => [nav, linkOfNew(data, change, nav)]).filter(([, link]) => link !== undefined));
		if (!origin) return links;
		const before = { ...origin.row, ...Object.fromEntries(DRAFT_FIELDS.map((field) => [field, row[field]])) };
		return data.linksAfter(set, { row: before, links }, row);
	}

	/** A row and those that are deleted with it, as [set, key] */
	function withChildren(data, set, key) {
		const stored = data.get(set, key);
		if (!stored) return [];
		const childrenOf = (nav) => {
			const target = data.navigation(set, nav).set;
			return storedChildren(data, set, stored.row, nav)
				.flatMap((row) => withChildren(data, target, data.keyOf(target, row)));
		};
		return [[set, key], ...data.info(set).cascade.flatMap(childrenOf)];
	}

	function storedChildren(data, set, row, nav) {
		try {
			return data.related(set, row, nav);
		} catch (error) {
			if (error instanceof ODataError) return []; // they are not on the device
			throw error;
		}
	}

	function markDraft(data, { set, key }, hasDraft) {
		const saved = keyAs(data, { set, key }, true), stored = data.get(set, saved);
		if (stored) data.put(set, saved, { ...stored, row: { ...stored.row, HasDraftEntity: hasDraft } });
	}

	/** @type {Record<Change["kind"], (data: Data, change: any) => void>} */
	const LAY = {
		create(data, change) {
			const { set, key, row, origin, parent } = change;
			data.put(set, key, { row, links: linksOfNew(data, change), from: [] });
			if (origin) markDraft(data, change, true);
			const owner = parent && data.get(parent.set, parent.key), list = owner?.links[parent.nav];
			if (!list) return;
			data.put(parent.set, parent.key, { ...owner, links: { ...owner.links, [parent.nav]: [...list, key] } });
		},
		update(data, { set, key, body, before }) {
			const stored = data.get(set, key) ?? before, row = { ...stored.row, ...body };
			data.put(set, key, { ...stored, row, links: data.linksAfter(set, stored, row) });
		},
		delete(data, { set, key, before }) {
			const { row } = data.get(set, key) ?? before;
			for (const child of withChildren(data, set, key)) data.remove(...child);
			if (row.IsActiveEntity === false) markDraft(data, { set, key }, false);
		},
		activate(data, { set, key, state }) {
			if (state !== "rejected") applySaved(data, set, key); // else the person still has the draft
		},
		upload(data, { set, key, field, medium, before }) {
			const stored = data.get(set, key) ?? before;
			data.put(set, key, { ...stored, row: { ...stored.row, ...fileFields(data, set, field, medium) } });
		}
	};

	/**
	 * @param {Data} base
	 * @param {Changes} changes
	 */
	function overlay(base, changes) {
		const data = base.copy();
		for (const change of changes.list) LAY[change.kind](data, change);
		return data;
	}

	/** One change set of the app: what it is based on, and where its changes go */
	class Work {
		/**
		 * @param {Data} base  what the server sent
		 * @param {Changes} changes
		 * @param {number} group  of the changes it makes
		 */
		constructor(base, changes, group) {
			this.base = base;
			this.changes = changes;
			this.group = group;
			/** What the app saw before */
			this.data = overlay(base, changes);
		}

		/** What the app sees now */
		view() {
			return overlay(this.base, this.changes);
		}
	}

	return { fileFields, withChildren, overlay, Work };
});
