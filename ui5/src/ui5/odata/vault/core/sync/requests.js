// What the changes of a group are as requests to UI5's models.
sap.ui.define(["../media", "../saved", "./path"], (Media, Saved, Path) => {
	"use strict";

	const { filesOf } = Media;
	const { keyAs } = Saved;
	const { entityPath } = Path;

	/**
	 * @typedef {object} ChangeRequest
	 * @property {"create" | "update" | "delete" | "action"} kind
	 * @property {string} set
	 * @property {string} path  relative to the service; create: of the list
	 * @property {Record<string, any>} [body]
	 * @property {string} [etag]
	 * @property {Record<string, any>} [row]  the stored row the change is based on
	 * @property {string} [action]
	 * @property {Record<string, any>} [parameters]
	 */

	const SERVER_FIELDS = new Set(["HasActiveEntity", "HasDraftEntity", "DraftMessages"]);
	/** A draft is one person's: its version does not matter */
	const ANY_VERSION = "*";

	/**
	 * A new row takes its own new rows along.
	 * @param {(body: any, change: Change) => any} [map]
	 */
	function newBody(changes, change, map = (body) => body) {
		const body = map({ ...change.body }, change);
		for (const child of changes.childrenOf(change).filter((c) => c.kind === "create")) {
			(body[child.parent.nav] ??= []).push(newBody(changes, child, map));
		}
		return body;
	}

	/** Whether a change is sent with the record it belongs to */
	function isInRecord(changes, change) {
		const owner = change.parent && changes.find(change.parent.set, change.parent.key);
		if (!owner) return false;
		return (change.kind === "create" && owner.kind === "create") || !!owner.deep || isInRecord(changes, owner);
	}

	/** The changes of a group that are requests of their own */
	const topOf = (changes, group) => group.filter((c) => !isInRecord(changes, c));

	/** @returns {ChangeRequest} */
	function requestOf(data, changes, change) {
		const { kind, set, key, etag, parent } = change;
		if (kind === "create") {
			const path = parent ? `${entityPath(data, parent.set, parent.key)}/${parent.nav}` : set;
			return { kind, set, path, body: data.dialect.body(set, newBody(changes, change)) };
		}
		const known = change.before ?? data.get(set, key);
		const row = { ...data.keyFields(set, key), ...known?.row };
		const path = entityPath(data, set, key);
		if (kind === "activate") return { kind: "action", set, path, action: change.action, etag: ANY_VERSION, row };
		return { kind, set, path, etag, row, body: data.dialect.body(set, change.body) };
	}

	/** @returns {ChangeRequest[]} */
	const requestsOf = (data, changes, group) => topOf(changes, group).map((c) => requestOf(data, changes, c));

	// ---------- a saved draft ----------

	/** What a change sends without its files: those are requests of their own */
	function draftBody(data, body, { set, kind }) {
		const files = new Set(filesOf(data.info(set)).filter((f) => body[f] || kind === "create"));
		const fields = Object.entries(body).filter(([f]) => !files.has(f));
		return Object.fromEntries(fields.map(([f, value]) => [f, f === "IsActiveEntity" ? false : value]));
	}

	/** An item that was deleted on the server meanwhile, and the person wants it: all of it */
	function lostRow(data, { set, before, body }) {
		const { properties, computed } = data.info(set);
		const known = Object.entries(before.row)
			.filter(([f]) => f in properties && !computed.includes(f) && !SERVER_FIELDS.has(f));
		return { ...Object.fromEntries(known), ...body };
	}

	/** What is said about a draft's row in all requests */
	function draftRow(data, change) {
		const { set } = change, key = keyAs(data, change, false);
		return { set, path: entityPath(data, set, key), row: data.keyFields(set, key), etag: ANY_VERSION };
	}

	/** @returns {ChangeRequest | null} */
	function draftRequest(data, changes, change) {
		const { set, kind, parent } = change, isThere = !!data.get(set, change.key);
		const create = (body) => {
			const path = `${entityPath(data, parent.set, keyAs(data, parent, false))}/${parent.nav}`;
			return { kind: /** @type {const} */ ("create"), set, path, body };
		};
		if (kind === "create") return create(newBody(changes, change, (body, c) => draftBody(data, body, c)));
		if (kind === "delete") return isThere ? { kind, ...draftRow(data, change) } : null;
		if (!isThere && parent) return create(draftBody(data, lostRow(data, change), { set, kind: "create" }));
		const body = draftBody(data, change.body, change);
		return Object.keys(body).length ? { kind: "update", ...draftRow(data, change), body } : null;
	}

	/** The requests that make the server's draft of a record what was saved here @returns {ChangeRequest[]} */
	function draftRequests(data, changes, root) {
		const direct = changes.inside(root).filter((c) => (
			c.kind !== "create" || changes.find(c.parent.set, c.parent.key)?.kind !== "create"));
		return [root, ...direct].map((c) => draftRequest(data, changes, c)).filter((request) => request !== null);
	}

	/** @returns {ChangeRequest} */
	const newDraftRequest = (data, changes, { set, ...root }) => (
		{ kind: "create", set, path: set, body: newBody(changes, { set, ...root }, (body, c) => draftBody(data, body, c)) });

	/** @param {Change} root @returns {ChangeRequest} */
	function editRequest(data, root) {
		const { set, key, etag, before } = root, row = { ...data.keyFields(set, key), ...before?.row };
		return { kind: "action", set, path: entityPath(data, set, key), etag, row,
			action: data.info(set).draft.edit, parameters: { PreserveChanges: true } };
	}

	/** @returns {ChangeRequest} */
	const activateRequest = (data, root) => (
		{ kind: "action", ...draftRow(data, root), action: data.info(root.set).draft.activate });

	/** @returns {ChangeRequest} */
	const discardRequest = (data, root) => ({ kind: "delete", ...draftRow(data, root) });

	/** The files of a record and its items: where they go in its draft */
	function draftFiles(data, changes, root) {
		return [root, ...changes.inside(root)].flatMap((c) => filesOf(data.info(c.set)).filter((f) => c.body[f])
			.map((field) => ({ path: `${entityPath(data, c.set, keyAs(data, c, false))}/${field}`, medium: c.body[field] })));
	}

	return { topOf, requestsOf, draftRequests, newDraftRequest, editRequest, activateRequest, discardRequest, draftFiles };
});
