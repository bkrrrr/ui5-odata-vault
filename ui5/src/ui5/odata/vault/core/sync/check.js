// Asks the server about changes: did they arrive, or why were they refused?
sap.ui.define(["../media", "./accept", "./path", "./requests"], (Media, Accept, Path, Requests) => {
	"use strict";

	const { filesOf } = Media;
	const { rowOf } = Accept;
	const { entityPath, filePath } = Path;
	const { topOf } = Requests;

	/** An error that says something about the version of a row */
	const OF_VERSION = new Set([400, 404, 409, 412, 428]);

	/** A row as the server has it now, or null */
	async function currentRow(server, data, { set, key }) {
		const raw = await server.read(entityPath(data, set, key));
		return raw && rowOf(data, set, data.dialect.row(set, raw));
	}

	const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b) || (a != null && b != null && String(a) === String(b));

	async function hasFile(server, path, medium) {
		const there = await server.file(path);
		return there !== undefined && there?.data === medium?.data;
	}

	/** Whether the server's row has all that was changed */
	async function hasAll(server, data, change, row) {
		const files = filesOf(data.info(change.set)).filter((f) => f in change.body);
		if (!Object.entries(change.body).every(([f, v]) => files.includes(f) || equal(row[f], v))) return false;
		for (const f of files) if (!await hasFile(server, filePath(data, change, f), change.body[f])) return false;
		return true;
	}

	/** Whether a change can tell if it arrived: not one that only leads to others, or has no key of its own yet */
	function canTell(data, { kind, set, body }) {
		if (kind === "update") return Object.keys(body).length > 0;
		return kind !== "create" || data.info(set).keys.every((k) => k in body);
	}

	async function isDone(server, data, change, row) {
		switch (change.kind) {
			case "upload": return !!row && hasFile(server, filePath(data, change, change.field), change.medium);
			case "delete": return !row;
			case "activate": return !row; // until then nobody else can take the draft away
			case "create": return !!row;
			default: return !!row && hasAll(server, data, change, row);
		}
	}

	/**
	 * A group whose answer got lost: did it arrive? One change that can tell is enough, since a group is done as a whole.
	 * @returns {Promise<{ arrived: boolean | null, rows: (object | null)[] }>}  null: nobody can tell
	 */
	async function arrived(server, data, changes, group) {
		const top = topOf(changes, group), rows = [];
		let answer = null;
		for (const change of [...top, ...top.filter((c) => c.deep).flatMap((c) => changes.inside(c))]) {
			const row = canTell(data, change) ? await currentRow(server, data, change) : null;
			rows.push(row);
			if (answer === null && canTell(data, change)) answer = await isDone(server, data, change, row);
		}
		return { arrived: answer, rows };
	}

	/** Marks rows that changed on the server. @returns {Promise<boolean>} whether somebody is editing one of the others */
	async function findConflicts(server, data, group) {
		let isEdited = false;
		for (const change of group.filter((c) => c.kind !== "create" && c.etag)) {
			const row = await currentRow(server, data, change);
			if (row?.["@odata.etag"] === change.etag) isEdited ||= row.HasDraftEntity === true;
			else {
				Object.assign(change, { state: "conflict", server: row,
					message: `${row ? "Changed" : "Deleted"} on the server in the meantime` });
			}
		}
		return isEdited;
	}

	/** Whether everything that should be deleted is gone already */
	async function isGone(server, data, group) {
		for (const change of group) if (change.kind !== "delete" || await currentRow(server, data, change)) return false;
		return true;
	}

	/** Why a group failed: rows that changed on the server are conflicts, everything else is a refusal */
	async function judge(server, data, group, { status, message }) {
		const isEdited = OF_VERSION.has(status) && await findConflicts(server, data, group);
		if (group.some((c) => c.state === "conflict")) {
			for (const change of group) if (change.state === "sending") change.state = "pending"; // waits with it
			return;
		}
		const state = isEdited && status === 409 ? "pending" : "rejected"; // a draft is saved or discarded some time
		for (const change of group) Object.assign(change, { state, message });
	}

	return { currentRow, arrived, isGone, judge };
});
