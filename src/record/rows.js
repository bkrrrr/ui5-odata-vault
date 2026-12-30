import { fixedFields, typedLiteral } from "./fixed.js";
import { segment, segments, typedKey } from "./shared.js";

const SKIP_NAVIGATION = new Set(["DraftAdministrativeData", "SiblingEntity"]);
/** The mock server does drafts itself */
const DRAFT_ACTIONS = new Set(["draftEdit", "draftActivate", "draftPrepare", "draftDiscard", "draftResume", "draftCopy"]);

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const compareKeys = ([a], [b]) => a.localeCompare(b, "en", { numeric: true });
const idOf = (set, key) => `${set} ${key}`;

/** V2 "/Date(1765411200000)/" (Edm.DateTime) → "2025-12-11T00:00:00", with an offset (DateTimeOffset) → ISO with Z */
function v2Date(value, type) {
	const match = typeof value === "string" && /^\/Date\((-?\d+)([+-]\d{4})?\)\/$/.exec(value);
	if (!match) return value;
	const text = new Date(Number(match[1])).toISOString().replace(/(?:\.000)?Z$/, "");
	return type === "Edm.DateTimeOffset" || match[2] ? `${text}Z` : text;
}

function parse(text) {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

function listOf(json) {
	const body = json.d ?? json;
	return [body.value, body.results, body].find(Array.isArray) ?? [body];
}

/** V4: "Orders(1)/items/$entity" of the answer's @odata.context */
function setOfContext(meta, json) {
	const context = json["@odata.context"];
	if (typeof context !== "string" || !context.includes("#")) return null;
	const [first, ...rest] = segments(context.split("#")[1].replace(/\/\$entity$/, "")).map(segment);
	const start = meta.sets[first?.name] ? first.name : meta.setOfType[first?.name];
	const set = rest.reduce((at, { name }) => meta.sets[at]?.navigation[name]?.set, start);
	return meta.sets[set] ? set : null;
}

/** @returns {string | null | undefined}  null: the path leads to no rows; undefined: it does not say */
function setOfPath(meta, [first, ...rest]) {
	if (!first || !meta.sets[first.name]) return undefined;
	let set = first.name;
	for (const { name } of rest) {
		const target = meta.sets[set].navigation[name]?.set;
		if (!target && !name.includes(".")) return null; // a property, $count, $value
		set = target ?? set;
	}
	return set;
}

/** The entity set the answer to this path holds */
function targetSet(meta, steps, json) {
	const set = setOfContext(meta, json) ?? setOfPath(meta, steps);
	if (set !== undefined) return set;
	const [first] = listOf(json); // a function import (V2): the rows say their type
	return meta.setOfType[first?.__metadata?.type] ?? null;
}

/** A key as the URL has it, by the set's key fields */
function keyIn(meta, { name, key }) {
	if (!meta.sets[name] || !key) return null;
	const isNamed = Object.keys(key).every((k) => !k.startsWith("#"));
	return meta.sets[name].keys.map((k, i) => (isNamed ? key[k] : key[`#${i}`]));
}

/** V2: a function import has the key as parameters */
function keyInQuery(meta, set, path) {
	const query = new URLSearchParams(path.split("?")[1] ?? "");
	const plain = (literal) => literal?.replace(/^(?:guid|datetime)?'(.*)'$/s, "$1").replace(/''/g, "'");
	return meta.sets[set].keys.map((k) => plain(query.get(k) ?? undefined));
}

/**
 * The action of a request, and the entity it is called on.
 * @returns {{ name: string, set: string, key: any[] } | null}
 */
function calledAction(meta, steps, path) {
	const [first] = steps, last = steps.at(-1);
	if (meta.version === "4.0" && steps.length >= 2 && last.name.includes(".")) {
		const key = keyIn(meta, first);
		return key && { name: last.name.split(".").at(-1), set: first.name, key };
	}
	const action = steps.length === 1 && !meta.sets[last.name] ? meta.actions[last.name] : null;
	return action?.set ? { name: last.name, set: action.set, key: keyInQuery(meta, action.set, path) } : null;
}

const effectsOf = (before, after) => Object.fromEntries(Object.entries(after)
	.filter(([f, v]) => f in before && !same(before[f], v)));
/** What was the same each time */
const common = (a, b) => Object.fromEntries(Object.entries(a).filter(([f, v]) => f in b && same(b[f], v)));

const objectsIn = (json) => listOf(json).filter((row) => row !== null && typeof row === "object");

class RowCollector {
	#meta;
	#tables = new Map();
	#created = new Set();
	#changed = new Set();
	/** Fields first seen after their entity changed, by its id */
	#late = new Map();
	/** The entities as last read, by id */
	#latest = new Map();
	/** Actions called on an entity that was not read since, by its id */
	#watches = new Map();
	#actions = new Map();

	constructor(meta) {
		this.#meta = meta;
	}

	take({ method, path, status, response }) {
		if (status >= 300) return;
		const isRead = method === "GET", steps = segments(decodeURIComponent(path.split("?")[0])).map(segment);
		if (!isRead) this.#noteChange(steps, path);
		const json = parse(response), set = json && targetSet(this.#meta, steps, json);
		if (!set) return;
		const fixed = isRead ? fixedFields(path) : {};
		for (const raw of objectsIn(json)) {
			const own = this.#setOf(raw) ?? set;
			this.#add(own, raw, { isRead, fixed: own === set ? fixed : {} });
			if (!isRead) this.#changed.add(idOf(own, this.#keyOf(own, raw)));
		}
	}

	result() {
		const sets = Object.fromEntries([...this.#tables].filter(([, table]) => table.size)
			.map(([set, table]) => [set, [...table].sort(compareKeys).map(([, row]) => row)]));
		const afterChange = [...this.#late].map(([id, fields]) => {
			const at = id.indexOf(" ");
			return { set: id.slice(0, at), key: id.slice(at + 1), fields: [...fields] };
		});
		return { sets, afterChange, actions: [...this.#actions.values()] };
	}

	/** V2 rows say what they are */
	#setOf(raw) {
		return this.#meta.setOfType[raw.__metadata?.type];
	}

	#keyOf(set, row) {
		const values = this.#meta.sets[set].keys.map((k) => row[k]);
		return values.includes(undefined) ? null : JSON.stringify(values);
	}

	#typedId(set, values) {
		const { keys, properties } = this.#meta.sets[set];
		return idOf(set, JSON.stringify(values.map((v, i) => typedKey(v, properties[keys[i]]))));
	}

	#noteChange(steps, path) {
		const key = steps.length ? keyIn(this.#meta, steps[0]) : null;
		if (key) this.#changed.add(this.#typedId(steps[0].name, key));
		const called = steps.length ? calledAction(this.#meta, steps, path) : null;
		if (called && !DRAFT_ACTIONS.has(called.name) && !called.key.includes(undefined)) this.#watch(called);
	}

	/** Remembers the entity as it was, to see what the action changed */
	#watch({ name, set, key }) {
		const id = this.#typedId(set, key), actionId = idOf(set, name);
		this.#changed.add(id);
		if (!this.#actions.has(actionId)) {
			const { bound = this.#meta.version === "4.0", returns = false } = this.#meta.actions[name] ?? {};
			const { keys } = this.#meta.sets[set];
			this.#actions.set(actionId, { name, set, bound, returns, keys, effects: {}, calls: 0, seen: 0 });
		}
		const action = this.#actions.get(actionId), before = this.#latest.get(id);
		action.calls++;
		if (before) this.#watches.set(id, [...this.#watches.get(id) ?? [], { action, before }]);
	}

	#noteEffects(id, row) {
		for (const { action, before } of this.#watches.get(id) ?? []) {
			const effects = effectsOf(before, row);
			action.effects = action.seen ? common(action.effects, effects) : effects;
			action.seen++;
		}
		this.#watches.delete(id);
	}

	/** The entity's own fields; what is nested in it goes to its own set */
	#fieldsOf(set, raw, context) {
		const { properties, navigation } = this.#meta.sets[set], isV2 = this.#meta.version === "2.0", row = {};
		for (const [field, value] of Object.entries(raw)) {
			if (field === "__metadata" || field.startsWith("@") || field.includes("@odata.")) continue;
			if (navigation[field]) this.#addNested(field, navigation[field].set, value, context);
			else row[field] = isV2 ? v2Date(value, properties[field]) : value;
		}
		return row;
	}

	#addNested(field, set, value, { isRead }) {
		if (!set || SKIP_NAVIGATION.has(field) || !value || value.__deferred) return;
		for (const child of [value.results ?? value].flat()) this.#add(set, child, { isRead, fixed: {} });
	}

	/** Fields the $filter fixed that the answer leaves out ($select): every row of it has them */
	#fixedOf(set, raw, fixed) {
		const { properties } = this.#meta.sets[set];
		return Object.fromEntries(Object.entries(fixed).filter(([field]) => field in properties && !(field in raw))
			.map(([field, value]) => [field, typedLiteral(value, properties[field], this.#meta.version)]));
	}

	#add(set, raw, context) {
		if (!this.#meta.sets[set] || !raw || typeof raw !== "object") return;
		if (raw.IsActiveEntity === false) return; // a draft: the mock server makes its own
		const row = { ...this.#fixedOf(set, raw, context.fixed), ...this.#fieldsOf(set, raw, context) };
		const key = this.#keyOf(set, row), id = idOf(set, key);
		if (key === null) return;
		this.#noteEffects(id, row);
		this.#latest.set(id, { ...this.#latest.get(id), ...row });
		if ("IsActiveEntity" in row) Object.assign(row, { HasActiveEntity: false, HasDraftEntity: false });
		this.#store(set, key, row, context.isRead);
	}

	#store(set, key, row, isRead) {
		const id = idOf(set, key);
		if (!this.#tables.has(set)) this.#tables.set(set, new Map());
		const table = this.#tables.get(set), known = table.get(key);
		if (this.#created.has(id)) return;
		if (known) this.#complete(id, known, row);
		else if (isRead) table.set(key, row);
		else this.#created.add(id); // first seen in the answer to a change: the scenario makes it
	}

	/** The first value seen of a field wins */
	#complete(id, known, row) {
		const added = Object.keys(row).filter((field) => !(field in known));
		for (const field of added) known[field] = row[field];
		if (added.length && this.#changed.has(id)) {
			this.#late.set(id, new Set([...this.#late.get(id) ?? [], ...added]));
		}
	}
}

/** The exchanges of one service, read in order, as rows per entity set */
export function rowsOf(meta, exchanges) {
	const rows = new RowCollector(meta);
	for (const exchange of exchanges) rows.take(exchange);
	return rows.result();
}
