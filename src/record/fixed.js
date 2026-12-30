/** `a and (b or c) and d` → its parts at the top level, and whether all brackets are closed in order */
function splitAnd(text) {
	const parts = [];
	let depth = 0, start = 0, isBalanced = true;
	for (const { 0: found, index } of text.matchAll(/'(?:[^']|'')*'|[()]| and /gi)) {
		if (found === "(") depth++;
		if (found === ")") depth--;
		if (depth < 0) isBalanced = false;
		if (depth === 0 && found.length === 5 && /^ and $/i.test(found)) {
			parts.push(text.slice(start, index));
			start = index + found.length;
		}
	}
	return { parts: [...parts, text.slice(start)], isBalanced: isBalanced && depth === 0 };
}

function withoutBrackets(text) {
	const inner = /^\((.*)\)$/s.exec(text.trim())?.[1];
	return inner !== undefined && splitAnd(inner).isBalanced ? withoutBrackets(inner) : text.trim();
}

const EQUALS = /^(\w+) eq ('(?:[^']|'')*'|-?\d+(?:\.\d+)?[mMdDfFlL]?|true|false)$/;

function equalsIn(expression) {
	const text = withoutBrackets(expression), { parts } = splitAnd(text);
	if (parts.length > 1) return parts.flatMap(equalsIn);
	const match = EQUALS.exec(text);
	return match ? [[match[1], match[2]]] : [];
}

/**
 * The fields a read's $filter fixes to one value: `Field eq value` joined by `and` at the top
 * (a smart filter bar's "Status: Open"). Parts with `or`, functions or paths fix nothing.
 * @returns {Record<string, string>}  field → the literal as written ('O', 5, true)
 */
export const fixedFields = (path) => Object.fromEntries(
	equalsIn(new URLSearchParams(path.split("?")[1] ?? "").get("$filter") ?? ""));

/** A $filter literal as the field's rows have it (V2: decimals and 64-bit numbers are strings) */
export function typedLiteral(literal, type, version) {
	if (literal.startsWith("'")) return literal.slice(1, -1).replace(/''/g, "'");
	if (literal === "true" || literal === "false") return literal === "true";
	const number = literal.replace(/[mMdDfFlL]$/, "");
	return version === "2.0" && /^Edm\.(?:Decimal|Int64)$/.test(type ?? "") ? number : Number(number);
}
