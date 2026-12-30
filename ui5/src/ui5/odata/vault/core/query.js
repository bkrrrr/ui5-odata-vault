// Query options on stored rows, in OData's order: $filter and $search, $count, $orderby, $skip, $top,
// then $expand and $select.
sap.ui.define([
	"./errors", "./filter", "./media", "./options", "./values"
], (Errors, parseFilter, Media, Options, Values) => {
	"use strict";

	const { ODataError } = Errors;
	const { filesOf, linkOf } = Media;
	const { count, parseExpand, parseOrderby, parseSearch, split } = Options;
	const { compareForSort } = Values;

	function search(rows, text, properties) {
		const terms = parseSearch(text), fields = Object.keys(properties).filter((p) => properties[p] === "Edm.String");
		return rows.filter((row) => terms.every((term) => fields.some((f) => row[f]?.toLowerCase().includes(term))));
	}

	/** The key comes last, so the order is the same each time and pages do not overlap */
	function sort(data, set, rows, orderby) {
		const byKey = data.info(set).keys.map((k) => ({ path: [k], descending: false }));
		const order = [...parseOrderby(orderby), ...byKey].map((o) => ({ ...o, type: data.typeOf(set, o.path) }));
		const compareBy = (a, b) => {
			for (const [i, { type, descending }] of order.entries()) {
				const result = compareForSort(a[i], b[i], type);
				if (result) return descending ? -result : result;
			}
			return 0;
		};
		return rows.map((row) => ({ row, by: order.map(({ path }) => data.read(set, row, path)) }))
			.sort((a, b) => compareBy(a.by, b.by)).map(({ row }) => row);
	}

	/**
	 * @param {Data} data
	 * @param {string} set  the entity set of the rows
	 * @param {object[]} rows
	 * @param {Record<string, string>} options
	 * @returns {{ value: object[], count: number | null }}
	 */
	function queryList(data, set, rows, options) {
		const { properties } = data.info(set);
		const filtered = options.$filter ? rows.filter(parseFilter(options.$filter, set, data)) : rows;
		const found = options.$search ? search(filtered, options.$search, properties) : filtered;
		const skip = count(options, "$skip") ?? 0, top = count(options, "$top") ?? Infinity;
		const page = sort(data, set, found, options.$orderby).slice(skip, skip + top);
		return { value: page.map((row) => queryOne(data, set, row, options)), count: options.$count === "true" ? found.length : null };
	}

	/** The fields of $select; the key is always there, as on most servers. null: all */
	function selectedFields({ keys, properties, navigation }, set, text = "*") {
		const names = split(text, ",");
		const wrong = names.find((n) => n !== "*" && !(n.split("/")[0] in properties) && !(n in navigation));
		if (wrong) throw new ODataError(400, `${set} has no property "${wrong}"`);
		return names.includes("*") ? null : new Set([...keys, ...names.map((n) => n.split("/")[0])]);
	}

	/** A file is only named, with an address UI5 shows instead of the server's */
	function fileLinks(data, set, row, fields) {
		return Object.assign({}, ...filesOf(data.info(set)).filter((name) => !fields || fields.has(name)).map((name) => {
			const medium = data.medium(set, row, name);
			return medium && { [`${name}@odata.mediaContentType`]: medium.type, [`${name}@odata.mediaReadLink`]: linkOf(medium) };
		}));
	}

	function expand(data, set, row, { name, options }) {
		const nav = data.navigation(set, name), rows = data.related(set, row, name);
		if (!nav.many) return { [name]: rows.length ? queryOne(data, nav.set, rows[0], options) : null };
		const list = queryList(data, nav.set, rows, options);
		return { ...list.count === null ? {} : { [`${name}@odata.count`]: list.count }, [name]: list.value };
	}

	/** One row with $expand and $select */
	function queryOne(data, set, row, options) {
		const info = data.info(set), fields = selectedFields(info, set, options.$select);
		const own = Object.entries(row).filter(([f]) => (
			info.properties[f] !== "Edm.Stream" && (!fields || f.startsWith("@") || fields.has(f))));
		return Object.assign(Object.fromEntries(own), fileLinks(data, set, row, fields),
			...parseExpand(options.$expand).map((item) => expand(data, set, row, item)));
	}

	return { queryList, queryOne };
});
