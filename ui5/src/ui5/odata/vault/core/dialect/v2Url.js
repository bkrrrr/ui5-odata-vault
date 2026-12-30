// The addresses of an OData V2 app, as V4 has them.
sap.ui.define(["../urlPath", "../errors", "../options", "./v2Values"], (UrlPath, Errors, Options, V2Values) => {
	"use strict";

	const { segment, segments } = UrlPath;
	const { ODataError, unsupported } = Errors;
	const { split } = Options;
	const { instant, timeOfDay } = V2Values;

	/** The value of a key in a URL (segment() has taken the quotes and guid, datetime, ... away) */
	function keyValue(raw, type) {
		if (type === "Edm.DateTime" || type === "Edm.DateTimeOffset") return instant(raw);
		if (type === "Edm.Time") return timeOfDay(raw);
		return type === "Edm.String" || type === "Edm.Guid" ? raw : raw.replace(/[LMDF]$/i, "");
	}

	const LITERALS = /(guid|datetimeoffset|datetime|time|binary|X)?'((?:[^']|'')*)'|([\w.]*[A-Za-z_][\w.]*)|(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)[LMDF]?(?![\w-])/gi;
	const QUOTED = { guid: (text) => text, time: timeOfDay, datetime: instant, datetimeoffset: instant };

	/** A V2 $filter with V4's literals */
	const filter = (text) => text.replace(LITERALS, (all, ...groups) => {
		const [kind, quoted, word, number] = groups;
		if (number !== undefined) return number;
		if (word === "substringof") return "v2.substringof";
		if (word !== undefined) return /^\d[\d.]*[LMDF]$/i.test(word) ? word.slice(0, -1) : all;
		if (kind === undefined) return all;
		const convert = QUOTED[kind.toLowerCase()];
		if (!convert) throw unsupported(`${kind}'...' in $filter`);
		return convert(quoted);
	});

	const inside = (paths, name) => paths.filter((p) => p[0] === name && p.length > 1).map((p) => p.slice(1));
	const joinOptions = (options, separator) => Object.entries(options).map(([name, value]) => `${name}=${value}`).join(separator);

	/** V2's flat $expand and $select ("items/product,customer") → V4's nested ones */
	function nested(sets, set, expands, selects) {
		const { navigation } = sets[set], own = selects.map(([name]) => name).filter((name) => !(name in navigation));
		const expand = [...new Set(expands.map(([name]) => name))].map((name) => {
			const target = navigation[name]?.set;
			if (!target) throw new ODataError(400, `${set} has no navigation property "${name}"`);
			// "items" alone, or nothing said about it: all its fields
			const isWhole = selects.some((p) => p[0] === name && p.length === 1);
			const options = joinOptions(nested(sets, target, inside(expands, name), isWhole ? [] : inside(selects, name)), ";");
			return options ? `${name}(${options})` : name;
		});
		return {
			...own.length && !own.includes("*") ? { $select: own.join(",") } : {},
			...expand.length ? { $expand: expand.join(",") } : {}
		};
	}

	function infoOf(sets, set) {
		if (!sets[set]) throw new ODataError(404, `There is no entity set "${set}"`);
		return sets[set];
	}

	function keyText(sets, set, key) {
		const { keys, properties } = infoOf(sets, set);
		return Object.entries(key).map(([name, raw]) => {
			const field = name.startsWith("#") ? keys[0] : name;
			return `${field}='${keyValue(raw, properties[field]).replace(/'/g, "''")}'`;
		}).join(",");
	}

	/** Orders(guid'...')/items → V4's address, the entity set it leads to, and the property if it names one */
	function pathOf(sets, text) {
		let set, property;
		const steps = segments(decodeURIComponent(text)).map(segment).map(({ name, key }, i) => {
			const info = sets[set];
			if (i === 0) set = name;
			else if (info?.navigation[name]) ({ set } = info.navigation[name]);
			else if (info?.properties[name]) property = name;
			return encodeURIComponent(key ? `${name}(${keyText(sets, set, key)})` : name);
		});
		return { path: steps.join("/"), set, property };
	}

	function parameters(text) {
		return new Map(text.split("&").filter(Boolean).map((part) => {
			const at = `${part}=`.indexOf("=");
			return [decodeURIComponent(part.slice(0, at)), decodeURIComponent(part.slice(at + 1).replace(/\+/g, " "))];
		}));
	}

	/** @type {Record<string, (value: string) => Record<string, string>>} */
	const OPTIONS = {
		$filter: (value) => ({ $filter: filter(value) }),
		$inlinecount: (value) => ({ $count: String(value === "allpages") }),
		$count: () => { throw unsupported("$count as an option in OData V2"); },
		$expand: () => ({}), $select: () => ({}), $format: () => ({})
	};

	/** The query options of a list or an entity, as V4 has them */
	function queryOf(sets, set, text) {
		const given = parameters(text);
		const [expands, selects] = ["$expand", "$select"].map((option) => (
			split(given.get(option) ?? "", ",").map((path) => path.split("/"))));
		const own = [...given].filter(([name]) => name.startsWith("$"))
			.map(([name, value]) => OPTIONS[name]?.(value) ?? { [name]: value });
		const options = Object.assign(expands.length || selects.length ? nested(sets, set, expands, selects) : {}, ...own);
		return Object.entries(options).map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join("&");
	}

	return { pathOf, queryOf };
});
