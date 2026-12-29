// Resource paths of OData URLs: Orders(ID=1)/items → their segments and keys.

/** Splits a resource path into segments; key predicates may contain "/" inside quotes. */
export function segments(path) {
	const out = [];
	let current = "", depth = 0, quoted = false;
	for (const ch of path) {
		if (ch === "'") quoted = !quoted;
		if (!quoted && ch === "(") depth++;
		if (!quoted && ch === ")") depth--;
		if (ch === "/" && depth === 0 && !quoted) {
			if (current) out.push(current);
			current = "";
		} else {
			current += ch;
		}
	}
	if (current) out.push(current);
	return out;
}

/**
 * "Travel(TravelUUID='A',IsActiveEntity=true)" →
 * { name: "Travel", key: { TravelUUID: "A", IsActiveEntity: "true" } }
 */
export function segment(text) {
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
export function typedKey(value, type) {
	if (value === undefined) return undefined;
	if (type === "Edm.Boolean") return value === "true";
	if (/^Edm\.(?:Int16|Int32|Byte|SByte|Double|Single)$/.test(type ?? "")) return Number(value);
	return value;
}
