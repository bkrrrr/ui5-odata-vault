// A draft that was saved on the device goes the way the service wants it: Edit, the changes, the files, Activate.
sap.ui.define(["../saved", "./requests", "./path"], (Saved, Requests, Path) => {
	"use strict";

	const { keyAs } = Saved;
	const { activateRequest, discardRequest, draftFiles, draftRequests, editRequest, newDraftRequest } = Requests;
	const { entityPath } = Path;

	/** The change that stands for a saved draft @param {Change[]} group */
	const draftOf = (group) => group.find((c) => c.deep) ?? null;

	/**
	 * @param {Server} server
	 * @param {{ data: Data, changes: Changes }} service
	 * @param {Change} root
	 * @param {() => Promise<void>} save
	 * @returns {Promise<Result>}  its one row is the saved record
	 */
	async function sendDraft(server, service, root, save) {
		const { data, changes } = service;
		const isNew = root.kind === "create";
		const start = await server.send([isNew ? newDraftRequest(data, changes, root) : editRequest(data, root)]);
		if (start.error) return start;
		root.isOnServer = true;
		await save();
		const result = await fillDraft(server, service, root);
		if (result.error) await server.send([discardRequest(data, root)]);
		delete root.isOnServer;
		return result;
	}

	async function fillDraft(server, { data, changes }, root) {
		const requests = root.kind === "create" ? [] : draftRequests(data, changes, root);
		if (requests.length) {
			const { error } = await server.send(requests);
			if (error) return { error };
		}
		for (const { path, medium } of draftFiles(data, changes, root)) {
			const { error } = await server.putFile(path, medium, "*");
			if (error) return { error };
		}
		return server.send([activateRequest(data, root)]);
	}

	/**
	 * After a lost connection: takes away what is left of our draft.
	 * @returns {Promise<boolean>}  false: there is a draft that may have somebody's work in it
	 */
	async function discardLeftover(server, data, root) {
		const path = entityPath(data, root.set, keyAs(data, root, false));
		const draft = await server.read(path);
		if (!draft) return true;
		if (!root.isOnServer && root.kind !== "create" && !await isUntouched(server, path)) return false;
		await server.send([discardRequest(data, root)]);
		delete root.isOnServer;
		return true;
	}

	async function isUntouched(server, path) {
		const admin = await server.read(`${path}/DraftAdministrativeData`);
		return !!admin?.CreationDateTime && admin.CreationDateTime === admin.LastChangeDateTime;
	}

	return { draftOf, sendDraft, discardLeftover };
});
