sap.ui.define(["../errors"], (Errors) => {
	"use strict";

	const { ODataError } = Errors;

	/** The server's row is what is stored from now on @param {Change} change */
	function takeServerRow(data, change) {
		const { set, key, server } = change, known = data.get(set, key);
		if (!server) data.remove(set, key);
		else if (known) {
			const row = { ...known.row, ...server };
			data.put(set, key, { ...known, row, links: data.linksAfter(set, known, row) });
		}
	}

	function drop(changes, change) {
		const { set, key, kind } = change;
		// without it, the draft is not what the person saved: it stays a draft
		const saves = changes.list.filter((c) => c.rows?.some(([s, k]) => s === set && k === key));
		changes.remove([change, ...kind === "upload" ? [] : changes.inside(change), ...saves]);
	}

	function sendAgain(changes, change) {
		const { state, server, group } = change;
		if (state !== "conflict") {
			for (const c of changes.list) if (c.group === group) Object.assign(c, { state: "pending", message: undefined });
			return;
		}
		if (!server) throw new ODataError(409, "It was deleted on the server: only dropping the change is possible");
		Object.assign(change, { state: "pending", etag: server["@odata.etag"], message: undefined });
		delete change.server;
	}

	/**
	 * Decides about a change the server did not take.
	 * @param {{ data: Data, changes: Changes }} work
	 * @param {Change} change
	 * @param {"mine" | "server"} choice
	 */
	function decide({ data, changes }, change, choice) {
		if (change.state === "conflict") takeServerRow(data, change);
		if (choice === "server") drop(changes, change);
		else sendAgain(changes, change);
	}

	return decide;
});
