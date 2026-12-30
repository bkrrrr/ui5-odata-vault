// What the server made of the changes goes into the stored rows.
sap.ui.define(["../media", "../overlay", "../saved", "./requests"], (Media, Overlay, Saved, Requests) => {
	"use strict";

	const { filesOf } = Media;
	const { fileFields } = Overlay;
	const { applySaved } = Saved;
	const { topOf } = Requests;

	/** The row's own fields of an answer, without its nested rows */
	function rowOf(data, set, row) {
		const { properties } = data.info(set);
		return Object.fromEntries(Object.entries(row).filter(([f]) => f in properties || f === "@odata.etag"));
	}

	/** The server gave another key: everything that knows the old one learns it */
	function rename({ data, changes }, { set, key }, row) {
		const next = data.keyOf(set, row);
		if (next === key) return;
		data.aliases.set(`${set}|${key}`, next);
		const old = data.keyFields(set, key);
		for (const change of changes.list) {
			if (change.parent?.set === set && change.parent.key === key) change.parent.key = next;
			if (change.kind === "upload" && change.set === set && change.key === key) change.key = next;
			renameReferences(data, change, { set, old, row });
		}
	}

	function renameReferences(data, change, { set, old, row }) {
		const { navigation, joins } = data.info(change.set);
		const pairs = Object.entries(joins).filter(([nav]) => !navigation[nav].many && navigation[nav].set === set)
			.flatMap(([, join]) => join);
		for (const fields of [change.body, change.row].filter(Boolean)) {
			for (const [own, other] of pairs) {
				if (fields[own] != null && fields[own] === old[other]) fields[own] = row[other];
			}
		}
	}

	/** A row's files and a draft of it go on: this is now the version they are based on */
	function rebase(data, changes, set, key) {
		const before = data.get(set, key), etag = before.row["@odata.etag"];
		for (const upload of changes.uploads(set, key)) Object.assign(upload, { etag, before });
		for (const { origin, set: own } of changes.list) {
			if (origin && own === set && data.keyOf(set, origin.row) === key) Object.assign(origin, { etag, before });
		}
	}

	function acceptActivated(data, { set, key }, raw) {
		applySaved(data, set, key);
		if (!raw) return;
		const row = rowOf(data, set, raw), saved = data.keyOf(set, row), known = data.get(set, saved);
		data.put(set, saved, { links: {}, from: ["sync"], ...known, row: { ...known?.row, ...row } });
	}

	/** The server told nothing about it: what was sent, of a version nobody knows */
	function acceptSent(data, { kind, set, key, body, row: created }) {
		const known = data.get(set, key);
		if (!known) {
			if (kind === "create") data.put(set, key, { row: created, links: {}, from: ["sync"] });
			return;
		}
		const row = { ...known.row, ...body };
		delete row["@odata.etag"];
		data.put(set, key, { ...known, row, links: data.linksAfter(set, known, row) });
	}

	function acceptRow(data, changes, change, raw) {
		const { kind, set, key, body } = change, known = data.get(set, key), row = rowOf(data, set, raw);
		acceptChildren(data, changes, change, raw);
		if (kind === "create") rename({ data, changes }, { set, key }, row);
		const merged = { ...known?.row, ...row };
		for (const f of filesOf(data.info(set))) if (f in body) merged[f] = body[f];
		const next = data.keyOf(set, row), links = known ? data.linksAfter(set, known, merged) : {};
		data.put(set, next, { row: merged, links, from: known?.from ?? ["sync"] });
		rebase(data, changes, set, next);
	}

	/** New rows that were sent with their new record */
	function acceptChildren(data, changes, change, raw) {
		const children = changes.childrenOf(change).filter((c) => c.kind === "create");
		for (const [i, child] of children.entries()) {
			const siblings = raw[child.parent.nav], { keys } = data.info(child.set);
			const same = siblings?.find((s) => keys.every((k) => s[k] === child.row[k])) ?? siblings?.[i];
			if (same) acceptRow(data, changes, child, same);
			else acceptSent(data, child);
		}
	}

	function acceptChange(data, changes, change, raw) {
		if (change.kind === "delete") data.remove(change.set, change.key);
		else if (change.kind === "activate") acceptActivated(data, change, raw);
		else if (raw) acceptRow(data, changes, change, raw);
		else acceptSent(data, change);
	}

	/** What the server made of a group goes into the stored rows, and the group is done */
	function accept(data, changes, group, rows) {
		const top = topOf(changes, group);
		for (const [i, change] of top.entries()) acceptChange(data, changes, change, rows[i]);
		for (const root of top.filter((c) => c.deep && c.kind === "update")) {
			for (const change of changes.inside(root)) acceptChange(data, changes, change, null);
		}
		changes.remove(group);
	}

	/** The server has a file now, and its row another version */
	function acceptFile(data, changes, change, etag) {
		const { set, key, field, medium } = change, known = data.get(set, key);
		changes.remove([change]);
		if (!known) return;
		const row = { ...known.row, ...fileFields(data, set, field, medium), "@odata.etag": etag };
		if (!etag) delete row["@odata.etag"];
		data.put(set, key, { ...known, row });
		rebase(data, changes, set, key);
	}

	return { rowOf, accept, acceptFile };
});
