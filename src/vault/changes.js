// Changes made while offline: a list that is sent later. What the server sent stays as it is; they are laid over it.

/**
 * @typedef {object} Change
 * @property {number} id  their order
 * @property {number} group  changes with the same number are sent together: all of them or none
 * @property {"create" | "update" | "delete" | "activate" | "upload"} kind  activate: saves a draft that is on
 *   the server, by the draft's key; upload: an image or file of a row
 * @property {string} set
 * @property {string} key  the row's key, as Data has it
 * @property {Record<string, any>} body  what is sent: the fields the app set
 * @property {Record<string, any>} [row]  create: the whole row as it is shown
 * @property {{ set: string, key: string, nav: string }} [parent]  the row in whose list it was made; the others have it
 *   if they came with a draft
 * @property {boolean} [deep]  a saved draft's record: it is sent as a draft, with the changes of its items
 * @property {boolean} [isOnServer]  deep: the server has the draft we made for it
 * @property {string} [field]  upload: where it belongs
 * @property {import("./media.js").Medium | null} [medium]  upload: null removes it
 * @property {string} [action]  activate: the service's action
 * @property {[string, string][]} [rows]  activate: the draft's rows, as [set, key]
 * @property {Origin} [origin]  of a draft's row: the saved one it was copied from
 * @property {string} [etag]  the version it was based on
 * @property {import("./Data.js").StoredRow} [before]  the row it was based on
 * @property {"draft" | "pending" | "sending" | "conflict" | "rejected" | "unclear"} state
 * @property {string} [message]  why the server did not take it
 * @property {object | null} [server]  conflict: the server's row now, null when it was deleted
 */

/**
 * @typedef {object} Origin
 * @property {Record<string, any>} row  as the app saw it, with changes that were not sent yet
 * @property {import("./Data.js").StoredRow["links"]} links
 * @property {string} [etag]  the version on the server
 * @property {import("./Data.js").StoredRow} [before]
 * @property {{ nav: string, set: string, key: string, row: object, before?: import("./Data.js").StoredRow }[]} children
 */

/** Far from any number a server gives */
const FIRST_NUMBER = -1_000_000_000;

/** A key the device makes up until the server gives the real one @param {string} type  its Edm type */
export function temporaryKey(type, id) {
	if (type === "Edm.String") return `$new-${id}`;
	return type === "Edm.Int32" ? FIRST_NUMBER - id : String(FIRST_NUMBER - id);
}

export const isTemporary = (value) => (typeof value === "string" && value.startsWith("$new-"))
	|| (value !== null && /^-?\d+$/.test(String(value)) && Number(value) <= FIRST_NUMBER);

export class Changes {
	/** @param {Change[]} list */
	constructor(list = []) {
		this.list = list;
	}

	copy() {
		// files are big, and an upload is never changed inside
		return new Changes(this.list.map((c) => (c.kind === "upload" ? { ...c } : structuredClone(c))));
	}

	get nextId() {
		return Math.max(0, ...this.list.map((c) => c.id)) + 1;
	}

	/** @param {Omit<Change, "id">} change */
	insert(change) {
		const added = /** @type {Change} */ ({ id: this.nextId, ...change });
		this.list.push(added);
		return added;
	}

	/** The latest change of a row: a discarded draft may be followed by a new one with the same key */
	find(set, key) {
		return this.list.findLast((c) => c.set === set && c.key === key && c.kind !== "activate" && c.kind !== "upload") ?? null;
	}

	/** The images and files of a row that are not sent yet */
	uploads(set, key) {
		return this.list.filter((c) => c.kind === "upload" && c.set === set && c.key === key);
	}

	/** The change that saves a draft on the server @param {string} key  the draft's */
	saving(set, key) {
		return this.list.find((c) => c.set === set && c.key === key && c.kind === "activate") ?? null;
	}

	/** The changes made in the lists of a changed row */
	childrenOf({ set, key }) {
		return this.list.filter((c) => c.parent?.set === set && c.parent.key === key);
	}

	/** ... and in the lists of those */
	inside(change) {
		return this.childrenOf(change).flatMap((c) => [c, ...this.inside(c)]);
	}

	remove(changes) {
		this.list = this.list.filter((c) => !changes.includes(c));
	}

	/** Two groups become one */
	join(group, other) {
		const first = Math.min(group, other);
		for (const c of this.list) if (c.group === group || c.group === other) c.group = first;
	}
}
