// Query options on stored rows, in OData's order: $filter and $search, $count, $orderby, $skip, $top,
// then $expand and $select.

import { ODataError } from "./errors.js";
import { parseFilter } from "./filter.js";
import { linkOf } from "./media.js";
import { count, parseExpand, parseOrderby, parseSearch, split } from "./options.js";
import { compareForSort } from "./values.js";

/**
 * @param {import("./Data.js").Data} data
 * @param {string} set  the entity set of the rows
 * @param {object[]} rows
 * @param {Record<string, string>} options
 * @returns {{ value: object[], count: number | null }}
 */
export function queryList(data, set, rows, options) {
	const { keys, properties } = data.info(set);
	let result = rows;
	if (options.$filter) result = result.filter(parseFilter(options.$filter, set, data));
	if (options.$search) {
		const terms = parseSearch(options.$search);
		const texts = Object.keys(properties).filter((p) => properties[p] === "Edm.String");
		result = result.filter((row) => terms.every((t) => texts.some((p) => row[p]?.toLowerCase().includes(t))));
	}
	const total = options.$count === "true" ? result.length : null;
	// the key comes last, so the order is the same each time and pages do not overlap
	const order = [...parseOrderby(options.$orderby), ...keys.map((k) => ({ path: [k], descending: false }))]
		.map((o) => ({ ...o, type: data.typeOf(set, o.path) }));
	result = result.map((row) => ({ row, by: order.map((o) => data.read(set, row, o.path)) }))
		.sort((a, b) => {
			for (const [i, o] of order.entries()) {
				const c = compareForSort(a.by[i], b.by[i], o.type);
				if (c) return o.descending ? -c : c;
			}
			return 0;
		})
		.map(({ row }) => row);
	const skip = count(options, "$skip") ?? 0, top = count(options, "$top");
	result = result.slice(skip, top === null ? undefined : skip + top);
	return { value: result.map((row) => queryOne(data, set, row, options)), count: total };
}

/** One row with $expand and $select. The key is always there, as on most servers. */
export function queryOne(data, set, row, options) {
	const { keys, properties, navigation } = data.info(set);
	const selected = split(options.$select ?? "*", ",");
	const wrong = selected.find((s) => s !== "*" && !(s.split("/")[0] in properties) && !(s in navigation));
	if (wrong) throw new ODataError(400, `${set} has no property "${wrong}"`);
	const all = selected.includes("*");
	const fields = new Set([...keys, ...selected.map((s) => s.split("/")[0])]);
	const out = Object.fromEntries(Object.entries(row).filter(([f]) => (all || f.startsWith("@") || fields.has(f))
		&& properties[f] !== "Edm.Stream"));
	for (const name of Object.keys(properties)) {
		if (properties[name] !== "Edm.Stream" || !(all || fields.has(name))) continue;
		const medium = data.medium(set, row, name);
		if (!medium) continue;
		out[`${name}@odata.mediaContentType`] = medium.type;
		out[`${name}@odata.mediaReadLink`] = linkOf(medium); // UI5 shows it instead of the server's address
	}
	for (const { name, options: inner } of parseExpand(options.$expand)) {
		const nav = data.navigation(set, name);
		const rows = data.related(set, row, name);
		if (nav.many) {
			const list = queryList(data, nav.set, rows, inner);
			if (list.count !== null) out[`${name}@odata.count`] = list.count;
			out[name] = list.value;
		} else {
			out[name] = rows.length ? queryOne(data, nav.set, rows[0], inner) : null;
		}
	}
	return out;
}
