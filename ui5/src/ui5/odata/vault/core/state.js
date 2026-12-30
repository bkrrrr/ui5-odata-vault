// What the app and the person can know about the vault.
sap.ui.define(["./media", "./saved", "./sync/send"], (Media, Saved, Send) => {
	"use strict";

	const { describe } = Media;
	const { keyAs } = Saved;
	const { isVisible } = Send;

	/**
	 * @typedef {object} VaultState
	 * @property {boolean} online  whether the server answered last time (and the device has a network)
	 * @property {boolean} busy  fetching, updating or sending
	 * @property {string | null} lastFetch  how old the oldest data is, ISO
	 * @property {SetInfo[]} sets  what is on the device, or should be
	 * @property {{ status: number, message: string } | null} problem  why the last fetch, update or sync failed
	 * @property {number} version  goes up when the app shows old data: refresh its models
	 * @property {number} pending  changes that are not sent yet, all services together
	 * @property {number} conflicts  how many of them need a decision
	 * @property {ChangeInfo[]} changes
	 * @property {number} drafts  records that are being edited on the device: not sent until the person saves them
	 *
	 * @typedef {object} SetInfo
	 * @property {string} service
	 * @property {string} name
	 * @property {string} set
	 * @property {string} filter
	 * @property {string} expand
	 * @property {string} with  the set it came with ($expand); empty: it was fetched itself
	 * @property {number} rows
	 * @property {string | null} fetchedAt  null: not loaded yet
	 * @property {number} pending  changes of this set that are not sent yet
	 * @property {number} conflicts  how many of them need a decision
	 *
	 * @typedef {object} ChangeInfo
	 * @property {string} id  for resolve()
	 * @property {string} service
	 * @property {string} set
	 * @property {string} key
	 * @property {string} title  its first text, to recognize it by
	 * @property {"create" | "update" | "delete" | "activate" | "upload"} kind  activate: a draft on the server is saved;
	 *   upload: an image or file
	 * @property {string} state  pending, or: conflict (changed on the server too), rejected (the server said no),
	 *   unclear (the connection broke, it may have arrived)
	 * @property {string} message
	 * @property {boolean} deleted  a conflict with a row that is no longer on the server
	 * @property {{ name: string, label: string, mine: any, server: any }[]} fields  what was changed
	 */

	const earliest = (times) => times.filter(Boolean).sort()[0] ?? null;

	/** What was fetched, and what is still to be loaded */
	function fetchedSets({ root, data, definitions }, keeps) {
		const missing = keeps.filter((k) => k.service === root && !definitions.has(k.name));
		return [...definitions.values(), ...missing].map(({ name, set, filter = "", expand = "", fetchedAt = null }) => ({
			service: root, name, set, filter, expand, with: "", fetchedAt,
			rows: [...data?.sets.get(set)?.values() ?? []].filter((stored) => stored.from.includes(name)).length
		}));
	}

	/** What came with it */
	function relatedSets({ root, data }, fetched) {
		const others = [...data?.sets ?? []].filter(([set, rows]) => rows.size && !fetched.some((f) => f.set === set));
		return others.map(([set, rows]) => {
			const from = fetched.filter(({ name }) => [...rows.values()].some((stored) => stored.from.includes(name)));
			return { service: root, name: set, set, filter: "", expand: "", rows: rows.size,
				with: from.map(({ name }) => name).join(", "), fetchedAt: earliest(from.map((f) => f.fetchedAt)) };
		});
	}

	/** A record's first text, or its key */
	function titleOf({ data, view }, { set, key, before }, shownKey) {
		const { properties, keys, computed } = data.info(set);
		const stored = view.get(set, key) ?? view.get(set, keyAs(data, { set, key }, true)) ?? before;
		const row = stored?.row ?? {};
		const field = Object.keys(properties).find((p) => properties[p] === "Edm.String" && row[p]
			&& !keys.includes(p) && !computed.includes(p));
		return field ? row[field] : shownKey;
	}

	function fieldsOf(data, { set, kind, field, medium, body, before, server }) {
		const { labels, properties } = data.info(set), theirs = server === undefined ? before?.row : server;
		const shown = (name, value) => (value && properties[name] === "Edm.Stream" ? describe(value) : value);
		return Object.entries(kind === "upload" ? { [field]: medium } : body).map(([name, mine]) => ({
			name, label: labels[name] ?? name, mine: shown(name, mine), server: shown(name, theirs?.[name]) ?? null
		}));
	}

	/** @returns {ChangeInfo} */
	function changeInfo(service, change) {
		const { root, data } = service, { id, set, kind, state, message = "" } = change, key = JSON.parse(change.key).join(", ");
		return { id: `${root}|${id}`, service: root, set, key, title: titleOf(service, change, key), kind, message,
			fields: fieldsOf(data, change), deleted: change.server === null, state: state === "sending" ? "pending" : state };
	}

	const needsDecision = ({ state }) => state !== "pending";

	/**
	 * @param {Service[]} services
	 * @param {Required<Keep>[]} keeps
	 * @returns {Pick<VaultState, "lastFetch" | "sets" | "pending" | "conflicts" | "changes" | "drafts">}
	 */
	function contentState(services, keeps) {
		const all = services.flatMap((service) => service.changes.list.map((change) => ({ service, change })));
		const changes = all.filter(({ change }) => change.state !== "draft" && isVisible(change))
			.map(({ service, change }) => changeInfo(service, change));
		const sets = services.flatMap((service) => {
			const fetched = fetchedSets(service, keeps);
			return [...fetched, ...relatedSets(service, fetched)];
		}).map((info) => {
			const own = changes.filter((c) => c.service === info.service && c.set === info.set);
			return { ...info, pending: own.length, conflicts: own.filter(needsDecision).length };
		});
		return {
			lastFetch: earliest(sets.map((s) => s.fetchedAt)), sets,
			pending: changes.length, conflicts: changes.filter(needsDecision).length, changes,
			drafts: all.filter(({ change }) => change.state === "draft" && !change.parent).length
		};
	}

	return contentState;
});
