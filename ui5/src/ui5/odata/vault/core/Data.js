// The stored rows of one service, in memory: entity set → key → row, and how the sets belong together.
// A row that was read through an $expand is stored in its own set, once.
sap.ui.define(["./metadata", "./errors"], (Metadata, Errors) => {
	"use strict";

	const { isDraftSet, isInside } = Metadata;
	const { ODataError, notStored, unsupported } = Errors;

	/**
	 * @typedef {object} StoredRow
	 * @property {Record<string, any>} row  the entity's own fields, "@odata.etag" included
	 * @property {Record<string, string[] | null>} links  navigation → keys of the rows an $expand returned for it;
	 *   null: the row changed since, so they may be others now
	 * @property {string[]} from  the fetches that returned it (their names)
	 */

	class Data {
		/** @param {Dialect} dialect  how the service talks */
		constructor(dialect) {
			this.dialect = dialect;
			this.meta = dialect.meta;
			/** @type {Map<string, Map<string, StoredRow>>} */
			this.sets = new Map();
			/** Entity sets a fetch without $filter has loaded: what is not here does not exist */
			this.complete = new Set();
			/** Entity sets a fetch asked for by name (not only through an $expand) */
			this.fetched = new Set();
			/** Entity sets whose plain list has drafts in it: some servers leave them out unless they are asked for */
			this.listsDrafts = new Set();
			/** Entity sets whose drafts a fetch has loaded, all that the user may see */
			this.allDrafts = new Set();
			this.indexes = new Map();
			/**
			 * The rows' images and files, as far as they were asked for: by "set|key"
			 * @type {Map<string, StoredMedia>}
			 */
			this.media = new Map();
			/** "set|key" as it was made on the device → the key the server gave: the app may still use the old one */
			this.aliases = new Map();
		}

		/** A copy to change; the rows themselves are shared and never changed in place */
		copy() {
			const copy = new Data(this.dialect);
			for (const [set, rows] of this.sets) copy.sets.set(set, new Map(rows));
			copy.complete = new Set(this.complete);
			copy.fetched = new Set(this.fetched);
			copy.listsDrafts = new Set(this.listsDrafts);
			copy.allDrafts = new Set(this.allDrafts);
			copy.media = new Map(this.media);
			copy.aliases = this.aliases;
			return copy;
		}

		info(set) {
			const info = this.meta.sets[set];
			if (!info) throw new ODataError(404, `There is no entity set "${set}"`);
			return info;
		}

		keyOf(set, row) {
			const values = this.info(set).keys.map((k) => row[k]);
			if (values.some((v) => v === undefined)) throw new ODataError(400, `A row of ${set} without its key`);
			return JSON.stringify(values);
		}

		/** The key as fields of a row */
		keyFields(set, key) {
			const values = JSON.parse(key);
			return Object.fromEntries(this.info(set).keys.map((k, i) => [k, values[i]]));
		}

		put(set, key, stored) {
			if (!this.sets.has(set)) this.sets.set(set, new Map());
			this.sets.get(set).set(key, stored);
			this.indexes.clear();
		}

		remove(set, key) {
			this.sets.get(set)?.delete(key);
			this.media.delete(`${set}|${key}`);
			this.indexes.clear();
		}

		get(set, key) {
			return this.sets.get(set)?.get(key) ?? null;
		}

		/**
		 * An image or a file of a row (Edm.Stream).
		 * @returns {Medium | null | undefined}  null: it has none; undefined: not on the device
		 */
		medium(set, row, field) {
			// the server leaves the field out: it is only there if it was changed on the device
			if (row[field] !== undefined) return row[field];
			return this.media.get(`${set}|${this.keyOf(set, row)}`)?.fields[field];
		}

		/** Whether a set's rows are all here, its drafts or the saved ones: what is not here does not exist */
		isComplete(set, drafts = false) {
			if (!drafts || !isDraftSet(this.info(set))) return this.complete.has(set);
			return this.allDrafts.has(set) || (this.listsDrafts.has(set) && this.complete.has(set));
		}

		/**
		 * All rows of a set, for a list: only of a set that was fetched
		 * @param {boolean} drafts  the request itself says whether it wants drafts
		 */
		list(set, drafts) {
			const info = this.info(set);
			if (!this.fetched.has(set)) throw notStored(`the list ${set}`);
			const rows = [...this.sets.get(set)?.values() ?? []].map((s) => s.row);
			if (drafts || !isDraftSet(info) || this.listsDrafts.has(set)) return rows;
			return rows.filter((row) => row.IsActiveEntity);
		}

		/**
		 * A row's links after it got other values. Which rows belong to it may depend on any of them, and where no
		 * fields connect the sets, only the server knows how.
		 */
		linksAfter(set, { row: before, links }, after) {
			const { properties, navigation, joins } = this.info(set);
			const text = (row, field) => JSON.stringify(row[field] ?? null);
			if (Object.keys(properties).every((f) => properties[f] === "Edm.Stream" || text(before, f) === text(after, f))) return links;
			return Object.fromEntries(Object.entries(links).map(([nav, keys]) => {
				const stays = joins[nav] || nav === "SiblingEntity" || nav === "DraftAdministrativeData"
					|| (navigation[nav]?.set && isInside(this.meta.sets, set, nav));
				return [nav, stays ? keys : null];
			}));
		}

		/** @returns {{ set: string, many: boolean, join: [string, string][] | undefined }} */
		navigation(set, name) {
			const info = this.info(set);
			const nav = info.navigation[name];
			if (!nav) throw new ODataError(400, `${set} has no navigation property "${name}"`);
			if (!nav.set) throw unsupported(`${set}/${name}: it leads to no entity set`);
			return { set: nav.set, many: nav.many, join: info.joins[name] };
		}

		/**
		 * The rows a navigation property leads to: by the fields that connect the sets, else by what the
		 * $expand returned when the row was fetched. An error when some of them may be missing.
		 */
		related(set, row, name) {
			if (name === "SiblingEntity" && isDraftSet(this.info(set))) return this.#sibling(set, row);
			const nav = this.navigation(set, name), links = this.get(set, this.keyOf(set, row))?.links[name];
			if (nav.join) return this.#joined(set, row, { ...nav, name, isKnown: !!links });
			if (links) return links.map((key) => this.get(nav.set, key)?.row).filter(Boolean);
			throw links === null ? notStored(`${set}/${name} of a changed record. Only the server knows what belongs to it now`)
				: notStored(`${set}/${name}. Fetch ${set} with $expand=${name}`);
		}

		#joined(set, row, { name, set: target, many, join, isKnown }) {
			const values = join.map(([own]) => row[own]);
			if (values.some((v) => v == null)) return [];
			const found = this.#index(target, join.map(([, other]) => other)).get(JSON.stringify(values)) ?? [];
			const toDrafts = isDraftSet(this.info(target)), fromDrafts = isDraftSet(this.info(set));
			// what has no drafts itself belongs to the saved rows
			const rows = toDrafts && !fromDrafts ? found.filter((r) => r.IsActiveEntity) : found;
			const isComplete = isKnown || this.isComplete(target, fromDrafts && row.IsActiveEntity === false);
			if (!isComplete && (many || !rows.length)) throw notStored(`${set}/${name}. Fetch ${set} with $expand=${name}`);
			return rows;
		}

		/** The draft of a saved row, or the saved row of a draft: servers may leave it out of an $expand */
		#sibling(set, row) {
			const saved = row.IsActiveEntity;
			const found = this.get(set, this.keyOf(set, { ...row, IsActiveEntity: !saved }));
			if (found) return [found.row];
			if (row[saved ? "HasDraftEntity" : "HasActiveEntity"] === false || this.isComplete(set, saved)) return [];
			throw notStored(`${set}/SiblingEntity. Fetch ${set} with $filter=IsActiveEntity eq ${!saved}`);
		}

		/** The rows of a set by the values of some fields; built once, until the data changes */
		#index(set, fields) {
			const id = JSON.stringify([set, fields]);
			if (!this.indexes.has(id)) {
				const index = new Map();
				for (const { row } of this.sets.get(set)?.values() ?? []) {
					const value = JSON.stringify(fields.map((f) => row[f]));
					if (index.has(value)) index.get(value).push(row);
					else index.set(value, [row]);
				}
				this.indexes.set(id, index);
			}
			return this.indexes.get(id);
		}

		// ---------- paths in $filter and $orderby ----------

		/** The entity set a path of navigation properties leads to */
		target(set, path) {
			return path.reduce((at, name) => this.navigation(at, name).set, set);
		}

		typeOf(set, path) {
			const owner = this.target(set, path.slice(0, -1));
			const type = this.info(owner).properties[path.at(-1)];
			if (!type) throw new ODataError(400, `${owner} has no property "${path.at(-1)}"`);
			if (!type.startsWith("Edm.") || type === "Edm.Stream") throw unsupported(`${owner}/${path.at(-1)} of the type ${type}`);
			return type;
		}

		/** The rows a path of navigation properties leads to */
		many(set, row, path) {
			let rows = [row], at = set;
			for (const name of path) {
				const from = at;
				rows = rows.flatMap((r) => this.related(from, r, name));
				at = this.navigation(at, name).set;
			}
			return { set: at, rows };
		}

		read(set, row, path) {
			const { rows } = path.length > 1 ? this.many(set, row, path.slice(0, -1)) : { rows: [row] };
			return rows[0]?.[path.at(-1)] ?? null;
		}
	}

	return Data;
});
