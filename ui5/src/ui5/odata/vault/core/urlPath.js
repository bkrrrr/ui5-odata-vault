// Paths of OData URLs: Orders(ID=1)/items. The recorder uses this file too (src/record/shared.js): no dependencies here.
sap.ui.define([], () => {
	"use strict";

	/** Splits a resource path into segments; key predicates may contain "/" inside quotes. */
	function segments(path) {
		const parts = [""];
		let depth = 0;
		for (const [text] of path.matchAll(/'[^']*'?|[()/]|[^'()/]+/g)) {
			if (text === "(") depth++;
			if (text === ")") depth--;
			if (text === "/" && depth === 0) parts.push("");
			else parts.push(parts.pop() + text);
		}
		return parts.filter(Boolean);
	}

	/**
	 * "Travel(TravelUUID='A',IsActiveEntity=true)" →
	 * { name: "Travel", key: { TravelUUID: "A", IsActiveEntity: "true" } }
	 */
	function segment(text) {
		const m = /^([^(]+)(?:\((.*)\))?$/.exec(text);
		if (!m) return { name: text, key: null };
		if (m[2] === undefined) return { name: m[1], key: null };
		const key = {};
		const parts = m[2].match(/(?:[^,']|'(?:[^']|'')*')+/g) ?? [];
		parts.forEach((part, i) => {
			const eq = part.match(/^\s*([\w.]+)\s*=(.*)$/);
			const raw = (eq ? eq[2] : part).trim();
			key[eq ? eq[1] : `#${i}`] = raw.replace(/^(?:guid|datetime|datetimeoffset|time)?'(.*)'$/s, "$1").replace(/''/g, "'");
		});
		return { name: m[1], key };
	}

	/** A key value from a URL as the row has it: numbers and booleans unquoted. */
	function typedKey(value, type) {
		if (value === undefined) return undefined;
		if (type === "Edm.Boolean") return value === "true";
		if (/^Edm\.(?:Int16|Int32|Byte|SByte|Double|Single)$/.test(type ?? "")) return Number(value);
		return value;
	}

	return { segments, segment, typedKey };
});
