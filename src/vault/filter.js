// $filter: parsed into a function that says of a row whether it matches. Null works as in the databases behind
// the services: comparing a missing value gives "unknown", and `not` of unknown stays unknown. Only `eq null`,
// `ne null` and `ne` with a value have an answer for it.

import { ODataError, unsupported } from "./errors.js";
import { compare } from "./values.js";

/** @type {[string, RegExp][]} */
const TOKENS = [
	["string", /'(?:[^']|'')*'/y],
	["guid", /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![\w-])/iy],
	["instant", /\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)/iy],
	["date", /\d{4}-\d\d-\d\d(?!\d)/y],
	["time", /\d\d:\d\d(?::\d\d(?:\.\d+)?)?/y],
	["number", /-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/iy],
	["path", /[\p{L}_][\p{L}\p{N}_.]*(?:\/(?:\$count|[\p{L}_][\p{L}\p{N}_.]*))*/uy],
	["mark", /[(),:]/y]
];
const TYPES = { string: "Edm.String", guid: "Edm.Guid", instant: "Edm.DateTimeOffset", date: "Edm.Date",
	time: "Edm.TimeOfDay", number: undefined };
const COMPARE = {
	eq: (c) => c === 0, ne: (c) => c !== 0, lt: (c) => c < 0, le: (c) => c <= 0, gt: (c) => c > 0, ge: (c) => c >= 0
};

const text = (f, type = "Edm.String") => ({ type, run: f });
const NUMBER = "Edm.Int32";
const FUNCTIONS = {
	// a missing text contains nothing
	contains: { ...text((a, b) => a.includes(b), "Edm.Boolean"), none: false },
	"v2.substringof": { ...text((a, b) => b.includes(a), "Edm.Boolean"), none: false }, // see dialect/v2.js
	startswith: { ...text((a, b) => a.startsWith(b), "Edm.Boolean"), none: false },
	endswith: { ...text((a, b) => a.endsWith(b), "Edm.Boolean"), none: false },
	tolower: text((a) => a.toLowerCase()),
	toupper: text((a) => a.toUpperCase()),
	trim: text((a) => a.trim()),
	concat: text((a, b) => a + b),
	length: text((a) => a.length, NUMBER),
	indexof: text((a, b) => a.indexOf(b), NUMBER),
	substring: text((a, from, length) => (length === undefined ? a.slice(from) : a.slice(from, from + length))),
	date: text((a) => new Date(a).toISOString().slice(0, 10), "Edm.Date"),
	year: text((a) => new Date(a).getUTCFullYear(), NUMBER),
	month: text((a) => new Date(a).getUTCMonth() + 1, NUMBER),
	day: text((a) => new Date(a).getUTCDate(), NUMBER)
};

function tokenize(source) {
	const tokens = [];
	let at = 0;
	while (at < source.length) {
		if (/\s/.test(source[at])) {
			at++;
			continue;
		}
		let found = null;
		for (const [kind, pattern] of TOKENS) {
			pattern.lastIndex = at;
			const m = pattern.exec(source);
			if (m) {
				found = { kind, text: m[0] };
				break;
			}
		}
		if (!found) throw unsupported(`$filter at "${source.slice(at, at + 30)}"`);
		tokens.push(found);
		at += found.text.length;
	}
	return tokens;
}

/**
 * An expression is { type, get(row, scope) }: its Edm type (if known) and its value for a row. `scope`
 * holds the variables of any/all: name → { set, row }.
 * @param {string} source  the $filter
 * @param {string} set  the entity set of the rows
 * @param {import("./Data.js").Data} data
 * @returns {(row: object) => boolean}
 */
export function parseFilter(source, set, data) {
	const tokens = tokenize(source);
	let at = 0;
	const peek = (kind, value) => tokens[at]?.kind === kind && (value === undefined || tokens[at].text === value);
	const take = (kind, value) => {
		if (!peek(kind, value)) {
			throw new ODataError(400, `$filter: expected ${value ?? kind} instead of "${tokens[at]?.text ?? "the end"}"`);
		}
		return tokens[at++].text;
	};
	const word = (...words) => (peek("path") && words.includes(tokens[at].text) ? tokens[at++].text : null);

	/** @param {Map<string, string>} variables  the variables of any/all → their entity set */
	function or(variables) {
		let left = and(variables);
		while (word("or")) {
			const a = left, b = and(variables);
			left = { type: "Edm.Boolean", get: (row, scope) => {
				const x = a.get(row, scope);
				if (x === true) return true;
				const y = b.get(row, scope);
				return y === true ? true : x === null || y === null ? null : false;
			} };
		}
		return left;
	}
	function and(variables) {
		let left = comparison(variables);
		while (word("and")) {
			const a = left, b = comparison(variables);
			left = { type: "Edm.Boolean", get: (row, scope) => {
				const x = a.get(row, scope);
				if (x === false) return false;
				const y = b.get(row, scope);
				return y === false ? false : x === null || y === null ? null : true;
			} };
		}
		return left;
	}
	function comparison(variables) {
		const a = unary(variables);
		if (word("in")) return oneOf(a, variables);
		const operator = word("eq", "ne", "lt", "le", "gt", "ge");
		if (!operator) return a;
		const b = unary(variables);
		const type = a.type ?? b.type;
		const isNull = a.isNull || b.isNull; // compared with the word null
		return { type: "Edm.Boolean", get: (row, scope) => {
			const x = a.get(row, scope) ?? null, y = b.get(row, scope) ?? null;
			if (x === null || y === null) {
				if (operator === "ne") return x !== y;
				return operator === "eq" && isNull ? x === y : null;
			}
			return COMPARE[operator](compare(x, y, type));
		} };
	}
	function oneOf(a, variables) {
		const values = [];
		take("mark", "(");
		do values.push(unary(variables)); while (peek("mark", ",") && take("mark"));
		take("mark", ")");
		return { type: "Edm.Boolean", get: (row, scope) => {
			const x = a.get(row, scope) ?? null;
			if (x === null) return null;
			return values.some((v) => {
				const y = v.get(row, scope) ?? null;
				return y !== null && compare(x, y, a.type ?? v.type) === 0;
			});
		} };
	}
	function unary(variables) {
		if (!word("not")) return primary(variables);
		const a = unary(variables);
		return { type: "Edm.Boolean", get: (row, scope) => {
			const x = a.get(row, scope) ?? null;
			return x === null ? null : !x;
		} };
	}
	function primary(variables) {
		if (peek("mark", "(")) {
			take("mark");
			const inner = or(variables);
			take("mark", ")");
			return inner;
		}
		const token = tokens[at];
		if (!token || token.kind === "mark") throw new ODataError(400, "$filter: a value is missing");
		at++;
		if (token.kind === "path") return peek("mark", "(") ? call(token.text, variables) : path(token.text, variables);
		const value = token.kind === "string" ? token.text.slice(1, -1).replace(/''/g, "'")
			: token.kind === "number" ? (Number.isSafeInteger(Number(token.text)) ? Number(token.text) : token.text) : token.text;
		return { type: TYPES[token.kind], get: () => value };
	}
	function path(name, variables) {
		if (name === "null") return { type: undefined, isNull: true, get: () => null };
		if (name === "true" || name === "false") return { type: "Edm.Boolean", get: () => name === "true" };
		const steps = name.split("/");
		const variable = variables.has(steps[0]) ? steps.shift() : null;
		const from = variable ? variables.get(variable) : set;
		const rowOf = (row, scope) => (variable ? scope[variable] : row);
		if (steps.at(-1) === "$count") {
			steps.pop();
			data.target(from, steps);
			return { type: NUMBER, get: (row, scope) => data.many(from, rowOf(row, scope), steps).rows.length };
		}
		return { type: data.typeOf(from, steps), get: (row, scope) => data.read(from, rowOf(row, scope), steps) };
	}
	function call(name, variables) {
		const steps = name.split("/");
		if (steps.length > 1 && ["any", "all"].includes(steps.at(-1))) return lambda(steps, variables);
		const known = FUNCTIONS[name];
		if (!known) throw unsupported(`the function ${name} in $filter`);
		const values = [];
		take("mark", "(");
		do values.push(or(variables)); while (peek("mark", ",") && take("mark"));
		take("mark", ")");
		return { type: known.type, get: (row, scope) => {
			const given = values.map((v) => v.get(row, scope) ?? null);
			return given.includes(null) ? known.none ?? null : known.run(...given);
		} };
	}
	/** items/any(i:i/quantity gt 5) */
	function lambda(steps, variables) {
		const all = steps.pop() === "all";
		const variable = variables.has(steps[0]) ? steps.shift() : null;
		const from = variable ? variables.get(variable) : set;
		const target = data.target(from, steps);
		take("mark", "(");
		let name = null, test = null;
		if (!peek("mark", ")")) {
			name = take("path");
			take("mark", ":");
			test = or(new Map(variables).set(name, target));
		}
		take("mark", ")");
		return { type: "Edm.Boolean", get: (row, scope) => {
			const { rows } = data.many(from, variable ? scope[variable] : row, steps);
			if (!test) return rows.length > 0;
			const matches = (r) => test.get(row, { ...scope, [name]: r }) === true;
			return all ? rows.every(matches) : rows.some(matches);
		} };
	}

	const expression = or(new Map());
	if (at < tokens.length) throw unsupported(`"${tokens[at].text}" in $filter`);
	return (row) => expression.get(row, {}) === true;
}
