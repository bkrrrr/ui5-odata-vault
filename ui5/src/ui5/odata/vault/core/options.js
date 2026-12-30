// The query options of a URL, and of an $expand's parentheses: { $filter, $orderby, $expand, ... }.
sap.ui.define(["./errors"], (Errors) => {
	"use strict";

	const { ODataError, unsupported } = Errors;

	const KNOWN = new Set(["$filter", "$orderby", "$expand", "$select", "$top", "$skip", "$count", "$search"]);

	/** Splits at a separator that is not inside quotes or parentheses */
	function split(text, separator) {
		const parts = [];
		let depth = 0, quote = null, start = 0;
		for (let i = 0; i < text.length; i++) {
			const c = text[i];
			if (quote) {
				if (c === quote) quote = null;
			} else if (c === "'" || c === "\"") quote = c;
			else if (c === "(") depth++;
			else if (c === ")") depth--;
			else if (c === separator && !depth) {
				parts.push(text.slice(start, i));
				start = i + 1;
			}
		}
		parts.push(text.slice(start));
		return parts.map((p) => p.trim()).filter(Boolean);
	}

	/** One option, checked: name and value */
	function add(options, name, value) {
		if (!KNOWN.has(name)) throw unsupported(name);
		options[name] = value;
	}

	/**
	 * The options in a URL's query. Those without a $ (sap-client, sap-language) are not the engine's business.
	 * @param {string} query  without the "?"
	 */
	function parseQuery(query) {
		const options = {};
		for (const part of query.split("&").filter(Boolean)) {
			const eq = part.indexOf("=");
			const name = decodeURIComponent(eq < 0 ? part : part.slice(0, eq));
			if (name.startsWith("$")) add(options, name, eq < 0 ? "" : decodeURIComponent(part.slice(eq + 1).replace(/\+/g, " ")));
		}
		return options;
	}

	/**
	 * "items($select=ID;$expand=product),customer" → [{ name: "items", options: {...} }, { name: "customer", options: {} }]
	 * @returns {{ name: string, options: Record<string, string> }[]}
	 */
	function parseExpand(text) {
		return split(text ?? "", ",").map((item) => {
			const m = /^([^(]+)(?:\((.*)\))?$/s.exec(item);
			if (!m) throw new ODataError(400, `$expand: "${item}"`);
			const name = m[1].trim();
			if (name === "*" || name.includes("/") || name.includes("$")) throw unsupported(`$expand=${name}`);
			const options = {};
			for (const part of split(m[2] ?? "", ";")) {
				const eq = part.indexOf("=");
				add(options, part.slice(0, eq).trim(), part.slice(eq + 1).trim());
			}
			return { name, options };
		});
	}

	/** "a desc,b/c" → [{ path: ["a"], descending: true }, { path: ["b", "c"], descending: false }] */
	function parseOrderby(text) {
		return split(text ?? "", ",").map((item) => {
			const m = /^([\p{L}\p{N}_/]+)(?:\s+(asc|desc))?$/u.exec(item);
			if (!m) throw unsupported(`$orderby=${item}`);
			return { path: m[1].split("/"), descending: m[2] === "desc" };
		});
	}

	/** A whole number of $top or $skip, or null when it is not given */
	function count(options, name) {
		if (options[name] === undefined) return null;
		if (!/^\d+$/.test(options[name])) throw new ODataError(400, `${name}=${options[name]}`);
		return Number(options[name]);
	}

	/** $search: words and "phrases", all of them must be found */
	function parseSearch(text) {
		const terms = (text ?? "").match(/"[^"]*"|\S+/g) ?? [];
		if (terms.some((t) => t === "OR" || t === "NOT" || /^[()]|\)$/.test(t))) throw unsupported(`$search=${text}`);
		return terms.filter((t) => t !== "AND").map((t) => t.replace(/^"|"$/g, "").toLowerCase());
	}

	return { split, parseQuery, parseExpand, parseOrderby, count, parseSearch };
});
