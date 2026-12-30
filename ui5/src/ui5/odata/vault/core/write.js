// The app's POST, PATCH, PUT and DELETE, done on the device.
sap.ui.define(["./drafts", "./engine", "./errors", "./media", "./rows"], (Drafts, Engine, Errors, Media, Rows) => {
	"use strict";

	const { activate, draftAction, edit, saveOnServer } = Drafts;
	const { answer, entityAnswer, locate, parseUrl } = Engine;
	const { ODataError, notStored, unsupported } = Errors;
	const { toBase64 } = Media;
	const { canDraft, checkNoDraft, createRow, fieldsOf, removeRow, updateRow, upload } = Rows;

	/** A row that was just made, with an $expand as far as the rows are on the device */
	function rowAnswer(work, { set, key }, options, status) {
		const view = work.view(), { row } = view.get(set, key);
		try {
			return entityAnswer(view, { set, row }, options, status);
		} catch (error) {
			if (!(error instanceof ODataError) || !options.$expand) throw error;
			return entityAnswer(view, { set, row }, { $select: options.$select ?? "*" }, status);
		}
	}

	function draft(work, { set, does, path, steps, options }, given) {
		const { data, changes } = work;
		if (!canDraft(data.info(set))) throw unsupported(`"${path}": drafts of this service`);
		const [row] = /** @type {Record<string, any>[]} */ (locate(data, steps.slice(0, 1), path).rows);
		if (does === "edit") return rowAnswer(work, { set, key: edit(work, set, row, given.PreserveChanges) }, options, 201);
		if (row.IsActiveEntity !== false) throw new ODataError(400, `"${path}": it is not a draft`);
		const key = data.keyOf(set, row), isLocal = changes.find(set, key)?.state === "draft";
		if (does !== "activate") return rowAnswer(work, { set, key }, options, 200); // the server checks it when it is sent
		const saved = isLocal ? activate(work, set, row) : saveOnServer(work, set, row, steps[1].name);
		return rowAnswer(work, { set, key: saved.key }, options, saved.isNew ? 201 : 200);
	}

	function putFile(work, { method, headers, body }, { set, row, field }) {
		const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body ?? new Uint8Array();
		const medium = method === "PUT"
			? { type: headers?.["content-type"] || "application/octet-stream", data: toBase64(bytes) } : null;
		checkNoDraft(work, set, row);
		upload(work, { set, key: work.data.keyOf(set, row) }, field, medium);
		return answer(204, null);
	}

	function post(work, { set, parent, options }, given, anySet) {
		const { data } = work;
		if (!anySet && !parent && !data.fetched.has(set)) throw notStored(`the list ${set}`);
		if (parent) checkNoDraft(work, parent.set, parent.row);
		const row = createRow(work, set, given, parent && { ...parent, key: data.keyOf(parent.set, parent.row) });
		return rowAnswer(work, { set, key: data.keyOf(set, row) }, options, 201);
	}

	function patch(work, { set, key, options }, given) {
		const { fields, nested } = fieldsOf(work.data, set, given);
		if (Object.keys(nested).length) throw unsupported(`${set} with nested rows in a PATCH`);
		for (const k of work.data.info(set).keys) delete fields[k];
		updateRow(work, { set, key }, fields);
		return rowAnswer(work, { set, key }, { $select: options.$select ?? "*" }, 200);
	}

	/** What can be done with a row, or with its field `end` */
	function methodsFor(data, set, end) {
		if (!end) return ["PATCH", "DELETE"];
		return data.info(set).properties[end.name] === "Edm.Stream" ? ["PUT", "DELETE"] : [];
	}

	/**
	 * Does one request of the app that changes data.
	 * @param {Work} work
	 * @param {{ method: string, url: string, headers?: Record<string, string>, body?: any }} request  url: relative to the
	 *   service root; body: text, or bytes of a PUT
	 * @param {boolean} anySet  also create in entity sets that were never fetched
	 * @returns {Answer}
	 */
	function write(work, request, anySet) {
		const { method, body } = request, url = parseUrl(request.url), given = () => JSON.parse(body || "{}");
		const action = method === "POST" ? draftAction(work.data, url.steps) : null;
		if (action) return draft(work, { ...url, ...action }, given());
		const { set, rows, single, parent, rest: [end] } = locate(work.data, url.steps, url.path);
		if (method === "POST" && !single && !end) return post(work, { set, parent, options: url.options }, given(), anySet);
		if (!single || !methodsFor(work.data, set, end).includes(method)) throw unsupported(`${method} ${url.path}`);
		return change(work, request, { ...url, set, row: rows[0], field: end?.name, given });
	}

	function change(work, request, { path, options, set, row, field, given }) {
		if (!row) throw new ODataError(404, `"${path}" does not exist`);
		if (field) return putFile(work, request, { set, row, field });
		const key = work.data.keyOf(set, row);
		checkNoDraft(work, set, row);
		if (request.method === "PATCH") return patch(work, { set, key, options }, given());
		removeRow(work, { set, key });
		return answer(204, null);
	}

	return write;
});
