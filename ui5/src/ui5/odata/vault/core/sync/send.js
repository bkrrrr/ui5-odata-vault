// Sends the changes, group by group, and finds out what became of each. Nothing is sent twice: a group is
// marked before it goes out, and if the answer gets lost, the server is asked whether it arrived.
sap.ui.define([
	"../temporaryKeys", "./accept", "./check", "./draft", "./path", "./requests"
], (TemporaryKeys, Accept, Check, Draft, Path, Requests) => {
	"use strict";

	const { isTemporary } = TemporaryKeys;
	const { accept, acceptFile } = Accept;
	const { arrived, currentRow, isGone, judge } = Check;
	const { discardLeftover, draftOf, sendDraft } = Draft;
	const { filePath } = Path;
	const { requestsOf } = Requests;

	/**
	 * @typedef {{ status: number, message: string }} Failure
	 * @typedef {{ error?: Failure, rows?: any[] }} Result
	 *
	 * @typedef {object} Server  how sync talks to one service; all of it throws when the server cannot be reached
	 * @property {(requests: ChangeRequest[]) => Promise<Result>} send  all or nothing
	 * @property {(path: string) => Promise<any>} read  one row, or null
	 * @property {(path: string) => Promise<Medium | null | undefined>} file
	 * @property {(path: string, medium: Medium | null, etag?: string) =>
	 *   Promise<{ error?: Failure, etag?: string | null }>} putFile  null removes it
	 */

	const isUnauthorized = ({ status }) => status === 401 || status === 403;
	/** An update without fields only leads to what changed inside its record */
	const isVisible = ({ kind, state, body }) => kind !== "update" || state !== "pending" || Object.keys(body).length > 0;
	const countOf = (group) => group.filter((c) => c.kind !== "update" || Object.keys(c.body).length).length;

	/** New rows a change refers to: they go first */
	function targetsOf(data, changes, group, change) {
		const { navigation, joins } = data.info(change.set);
		const row = { ...change.before?.row, ...change.row, ...change.body };
		const created = changes.list.filter((c) => c.kind === "create" && c.state !== "draft" && !group.includes(c));
		const isTarget = (c, join) => join.every(([own, other]) => row[own] != null && c.row[other] === row[own]);
		return Object.entries(joins).filter(([nav]) => !navigation[nav].many)
			.flatMap(([nav, join]) => created.filter((c) => c.set === navigation[nav].set && isTarget(c, join)));
	}

	/** What has to go before a group */
	function waitsFor(data, changes, group) {
		return group.flatMap((change) => {
			// in one request CAP would save the draft as it was before them
			if (change.kind === "activate") {
				const isOfDraft = (c) => change.rows.some(([set, key]) => c.set === set && c.key === key);
				return changes.list.filter((c) => c !== change && isOfDraft(c));
			}
			// the row itself has to be there, and an upload gives it a new ETag
			if (change.kind === "upload") return [changes.find(change.set, change.key)].filter(Boolean);
			return targetsOf(data, changes, group, change);
		});
	}

	/** Whether a field holds a key only this device knows: the server must never get it */
	function refersToTemporary(data, change) {
		if (change.kind === "upload") return JSON.parse(change.key).some(isTemporary);
		const { navigation, joins } = data.info(change.set);
		return Object.entries(joins).filter(([nav]) => !navigation[nav].many)
			.some(([, join]) => join.some(([own]) => isTemporary(change.body[own])));
	}

	const mark = (group, state, message) => {
		for (const change of group) Object.assign(change, { state, message });
	};

	class Sync {
		#data;
		#changes;
		#server;
		#save;
		#tried = new Set();
		sent = 0;

		/**
		 * @param {object} service
		 * @param {Data} service.data  what the server sent; gets the results
		 * @param {Changes} service.changes
		 * @param {Server} server
		 * @param {() => Promise<void>} save  keeps data and changes; called before and after each group
		 */
		constructor({ data, changes }, server, save) {
			this.#data = data;
			this.#changes = changes;
			this.#server = server;
			this.#save = save;
		}

		/** Sends all changes that can go. @returns {Promise<number>}  how many were sent */
		async run() {
			for (let group = this.#next(); group; group = this.#next()) {
				this.#tried.add(group[0].group);
				if (await this.#isReady(group)) await this.#send(group);
				await this.#save();
			}
			return this.sent;
		}

		#next() {
			const { list } = this.#changes, ids = new Set(list.map((c) => c.group));
			return [...ids].filter((id) => !this.#tried.has(id)).map((id) => list.filter((c) => c.group === id))
				.find((group) => group.every((c) => c.state === "pending" || c.state === "sending")
					&& !waitsFor(this.#data, this.#changes, group).length);
		}

		/** Whether a group may go out. One that was on its way before may have arrived */
		async #isReady(group) {
			if (group.some((c) => c.state === "sending") && !await this.#isLost(group)) return false;
			if (!group.some((c) => refersToTemporary(this.#data, c))) return true;
			mark(group, "rejected", "It refers to a new record that the server does not have yet");
			return false;
		}

		/** Whether a group never arrived */
		async #isLost(group) {
			const { arrived: isThere, rows } = await arrived(this.#server, this.#data, this.#changes, group);
			if (isThere) {
				this.#accept(group, rows, rows[0]?.["@odata.etag"]);
				return false;
			}
			if (isThere === null) {
				mark(group, "unclear",
					"The connection broke while this was being sent. The server may have it already.");
				return false;
			}
			const root = draftOf(group);
			if (!root || await discardLeftover(this.#server, this.#data, root)) return true;
			mark(group, "pending", "There is a draft of this record on the server: save or discard it first");
			return false;
		}

		async #send(group) {
			mark(group, "sending");
			await this.#save();
			const { error, rows, etag } = await this.#transmit(group);
			if (!error) this.#accept(group, rows, etag);
			else if (await isGone(this.#server, this.#data, group)) this.#accept(group, group.map(() => null));
			else await judge(this.#server, this.#data, group, error);
		}

		/** @returns {Promise<Result & { etag?: string | null }>} */
		async #transmit(group) {
			const root = draftOf(group), service = { data: this.#data, changes: this.#changes };
			try {
				if (group[0].kind === "upload") return await this.#sendFile(group[0]);
				if (root) return await sendDraft(this.#server, service, root, this.#save);
				return await this.#server.send(requestsOf(this.#data, this.#changes, group));
			} catch (error) {
				if (isUnauthorized(error) && !root?.isOnServer) mark(group, "pending"); // it was not even looked at
				await this.#save();
				throw error;
			}
		}

		async #sendFile(change) {
			// the version is not known after some answers; without one, a server with ETags refuses
			change.etag ??= (await currentRow(this.#server, this.#data, change))?.["@odata.etag"];
			const path = filePath(this.#data, change, change.field);
			const result = await this.#server.putFile(path, change.medium, change.etag);
			if (result.error || result.etag) return result;
			return { etag: (await currentRow(this.#server, this.#data, change))?.["@odata.etag"] };
		}

		#accept(group, rows, etag) {
			this.sent += countOf(group);
			if (group[0].kind === "upload") acceptFile(this.#data, this.#changes, group[0], etag);
			else accept(this.#data, this.#changes, group, rows);
		}
	}

	return { isVisible, Sync };
});
