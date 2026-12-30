// $filter: parsed into a function that says of a row whether it matches. Null works as in the databases behind
// the services: comparing a missing value gives "unknown", and `not` of unknown stays unknown. Only `eq null`,
// `ne null` and `ne` with a value have an answer for it.
sap.ui.define(["./errors", "./values"], (Errors, Values) => {
	"use strict";

	const { ODataError, unsupported } = Errors;
	const { compare } = Values;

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

	function tokenAt(source, at) {
		for (const [kind, pattern] of TOKENS) {
			pattern.lastIndex = at;
			const match = pattern.exec(source);
			if (match) return { kind, text: match[0] };
		}
		throw unsupported(`$filter at "${source.slice(at, at + 30)}"`);
	}

	function tokenize(source) {
		const tokens = [], end = source.trimEnd().length;
		for (let at = 0; at < end;) {
			at += /^\s*/.exec(source.slice(at))?.[0].length ?? 0;
			const token = tokenAt(source, at);
			tokens.push(token);
			at += token.text.length;
		}
		return tokens;
	}

	function literalOf({ kind, text: written }) {
		if (kind === "string") return written.slice(1, -1).replace(/''/g, "'");
		return kind === "number" && Number.isSafeInteger(Number(written)) ? Number(written) : written;
	}

	/**
	 * @typedef {object} Expression
	 * @property {string} [type]  its Edm type, if known
	 * @property {boolean} [isNull]  the word null
	 * @property {(row: any, scope: Record<string, any>) => any} get  scope: the rows of the variables of any/all
	 */

	/** @returns {Expression} */
	const condition = (get) => ({ type: "Edm.Boolean", get });

	/** or: true decides; and: false decides @param {boolean} decisive @returns {Expression} */
	const combine = (a, b, decisive) => condition((row, scope) => {
		const x = a.get(row, scope);
		if (x === decisive) return decisive;
		const y = b.get(row, scope);
		if (y === decisive) return decisive;
		return x === null || y === null ? null : !decisive;
	});

	const comparison = (a, b, operator) => condition((row, scope) => {
		const x = a.get(row, scope) ?? null, y = b.get(row, scope) ?? null;
		if (x !== null && y !== null) return COMPARE[operator](compare(x, y, a.type ?? b.type));
		if (operator === "ne") return x !== y;
		return operator === "eq" && (a.isNull || b.isNull) ? x === y : null;
	});

	const oneOf = (a, values) => condition((row, scope) => {
		const x = a.get(row, scope) ?? null;
		if (x === null) return null;
		return values.some((v) => {
			const y = v.get(row, scope) ?? null;
			return y !== null && compare(x, y, a.type ?? v.type) === 0;
		});
	});

	const not = (a) => condition((row, scope) => {
		const x = a.get(row, scope) ?? null;
		return x === null ? null : !x;
	});

	class FilterParser {
		#tokens;
		#at = 0;
		#set;
		#data;

		constructor(source, set, data) {
			this.#tokens = tokenize(source);
			this.#set = set;
			this.#data = data;
		}

		parse() {
			const expression = this.#or(new Map());
			if (this.#at < this.#tokens.length) throw unsupported(`"${this.#tokens[this.#at].text}" in $filter`);
			return expression;
		}

		#peek(kind, value) {
			const token = this.#tokens[this.#at];
			return token?.kind === kind && (value === undefined || token.text === value);
		}
		#take(kind, value) {
			if (this.#peek(kind, value)) return this.#tokens[this.#at++].text;
			throw new ODataError(400, `$filter: expected ${value ?? kind} instead of "${this.#tokens[this.#at]?.text ?? "the end"}"`);
		}
		#word(...words) {
			return this.#peek("path") && words.includes(this.#tokens[this.#at].text) ? this.#tokens[this.#at++].text : null;
		}
		/** (a, b, c) */
		#list(parseOne) {
			const values = [];
			this.#take("mark", "(");
			do values.push(parseOne()); while (this.#peek("mark", ",") && this.#take("mark"));
			this.#take("mark", ")");
			return values;
		}

		/** @param {Map<string, string>} variables  the variables of any/all → their entity set @returns {Expression} */
		#or(variables) {
			let left = this.#and(variables);
			while (this.#word("or")) left = combine(left, this.#and(variables), true);
			return left;
		}
		#and(variables) {
			let left = this.#comparison(variables);
			while (this.#word("and")) left = combine(left, this.#comparison(variables), false);
			return left;
		}
		#comparison(variables) {
			const a = this.#unary(variables);
			if (this.#word("in")) return oneOf(a, this.#list(() => this.#unary(variables)));
			const operator = this.#word("eq", "ne", "lt", "le", "gt", "ge");
			return operator ? comparison(a, this.#unary(variables), operator) : a;
		}
		#unary(variables) {
			return this.#word("not") ? not(this.#unary(variables)) : this.#primary(variables);
		}
		/** @returns {Expression} */
		#primary(variables) {
			if (this.#peek("mark", "(")) {
				this.#take("mark");
				const inner = this.#or(variables);
				this.#take("mark", ")");
				return inner;
			}
			const token = this.#tokens[this.#at++];
			if (!token || token.kind === "mark") throw new ODataError(400, "$filter: a value is missing");
			if (token.kind === "path") {
				return this.#peek("mark", "(") ? this.#call(token.text, variables) : this.#path(token.text, variables);
			}
			const value = literalOf(token);
			return { type: TYPES[token.kind], get: () => value };
		}

		/** A path from the row, or from a variable's */
		#start(path, variables) {
			const [first, ...rest] = path.split("/");
			if (!variables.has(first)) return { from: this.#set, steps: [first, ...rest], rowOf: (row) => row };
			return { from: variables.get(first), steps: rest, rowOf: (_, scope) => scope[first] };
		}
		/** @returns {Expression} */
		#path(name, variables) {
			if (name === "null") return { isNull: true, get: () => null };
			if (name === "true" || name === "false") return condition(() => name === "true");
			const data = this.#data, { from, steps, rowOf } = this.#start(name, variables);
			if (steps.at(-1) !== "$count") {
				return { type: data.typeOf(from, steps), get: (row, scope) => data.read(from, rowOf(row, scope), steps) };
			}
			const path = steps.slice(0, -1);
			data.target(from, path);
			return { type: NUMBER, get: (row, scope) => data.many(from, rowOf(row, scope), path).rows.length };
		}
		/** @returns {Expression} */
		#call(name, variables) {
			if (/\/(?:any|all)$/.test(name)) return this.#lambda(name, variables);
			const known = FUNCTIONS[name];
			if (!known) throw unsupported(`the function ${name} in $filter`);
			const values = this.#list(() => this.#or(variables));
			return { type: known.type, get: (row, scope) => {
				const given = values.map((v) => v.get(row, scope) ?? null);
				return given.includes(null) ? known.none ?? null : known.run(...given);
			} };
		}
		/** items/any(i:i/quantity gt 5) */
		#lambda(name, variables) {
			const data = this.#data, { from, steps, rowOf } = this.#start(name.slice(0, name.lastIndexOf("/")), variables);
			const quantifier = name.endsWith("/all") ? "every" : "some", target = data.target(from, steps);
			this.#take("mark", "(");
			const variable = this.#peek("mark", ")") ? null : this.#take("path");
			if (variable) this.#take("mark", ":");
			const test = variable ? this.#or(new Map(variables).set(variable, target)) : condition(() => true);
			this.#take("mark", ")");
			return condition((row, scope) => data.many(from, rowOf(row, scope), steps).rows[quantifier]((r) => (
				test.get(row, variable ? { ...scope, [variable]: r } : scope) === true)));
		}
	}

	/**
	 * @param {string} source  the $filter
	 * @param {string} set  the entity set of the rows
	 * @param {Data} data
	 * @returns {(row: object) => boolean}
	 */
	function parseFilter(source, set, data) {
		const expression = new FilterParser(source, set, data).parse();
		return (row) => expression.get(row, {}) === true;
	}

	return parseFilter;
});
