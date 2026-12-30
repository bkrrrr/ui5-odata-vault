// OData V2 ↔ V4: the app and the server speak V2, the stored rows and the engine V4.

import { segment, segments } from "../../record/path.js";
import { ODataError, unsupported } from "../errors.js";
import { split } from "../options.js";

const TYPES = { "Edm.DateTime": "Edm.DateTimeOffset", "Edm.Time": "Edm.TimeOfDay" };
const DATE = /^\/Date\((-?\d+)(?:[+-]\d+)?\)\/$/;
const DURATION = /^-?P(?:\d+D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)(\.\d+)?S)?$/;
const HEADERS = { "Content-Type": "application/json;charset=utf-8", DataServiceVersion: "2.0" };

const two = (n = "0") => n.padStart(2, "0");

/** A time as text: V2's datetime has no zone and means UTC here */
const instant = (text) => new Date(/(?:Z|[+-]\d\d:\d\d)$/i.test(text) ? text : `${text}Z`).toISOString();

function timeOfDay(text) {
	const m = DURATION.exec(text);
	if (!m) throw new ODataError(400, `"${text}" is no time`);
	return `${two(m[1])}:${two(m[2])}:${two(m[3])}${m[4] ?? ""}`;
}
function duration(text) {
	const [hours, minutes, seconds = "00"] = text.split(":");
	return `PT${hours}H${minutes}M${seconds}S`;
}

/** A value of the JSON as it is stored */
function toInner(value, type) {
	if (typeof value !== "string") return value;
	if (type === "Edm.DateTime" || type === "Edm.DateTimeOffset") {
		const date = DATE.exec(value);
		return date ? new Date(Number(date[1])).toISOString() : instant(value);
	}
	return type === "Edm.Time" ? timeOfDay(value) : value;
}

/** A stored value as the JSON has it */
function toWire(value, type) {
	if (value === null || value === undefined) return null;
	if (type === "Edm.DateTime") return `/Date(${Date.parse(value)})/`;
	if (type === "Edm.DateTimeOffset") return `/Date(${Date.parse(value)}+0000)/`;
	return type === "Edm.Time" ? duration(value) : value;
}

/** A stored value as V2 writes it in a URL */
export function literal(value, type) {
	switch (type) {
		case "Edm.String": return `'${String(value).replace(/'/g, "''")}'`;
		case "Edm.Guid": return `guid'${value}'`;
		case "Edm.DateTime": return `datetime'${new Date(value).toISOString().replace(/\.000Z$|Z$/, "")}'`;
		case "Edm.DateTimeOffset": return `datetimeoffset'${new Date(value).toISOString().replace(/\.000Z$/, "Z")}'`;
		case "Edm.Time": return `time'${duration(value)}'`;
		case "Edm.Int64": return `${value}L`;
		case "Edm.Decimal": return `${value}M`;
		case "Edm.Double": return `${value}d`;
		case "Edm.Single": return `${value}f`;
		default: return String(value);
	}
}

/** The value of a key in a URL (segment() has taken the quotes and guid, datetime, ... away) */
function keyValue(raw, type) {
	if (type === "Edm.DateTime" || type === "Edm.DateTimeOffset") return instant(raw);
	if (type === "Edm.Time") return timeOfDay(raw);
	return type === "Edm.String" || type === "Edm.Guid" ? raw : raw.replace(/[LMDF]$/i, "");
}

const LITERALS = /(guid|datetimeoffset|datetime|time|binary|X)?'((?:[^']|'')*)'|([\w.]*[A-Za-z_][\w.]*)|(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)[LMDF]?(?![\w-])/gi;

/** A V2 $filter with V4's literals */
function filter(text) {
	return text.replace(LITERALS, (all, kind, quoted, word, number) => {
		if (number !== undefined) return number;
		if (word === "substringof") return "v2.substringof";
		if (word !== undefined) return /^\d[\d.]*[LMDF]$/i.test(word) ? word.slice(0, -1) : all;
		switch (kind?.toLowerCase()) {
			case undefined: return all;
			case "guid": return quoted;
			case "time": return timeOfDay(quoted);
			case "datetime": case "datetimeoffset": return instant(quoted);
			default: throw unsupported(`${kind}'...' in $filter`);
		}
	});
}

/** V2's flat $expand and $select ("items/product,customer") → V4's nested ones */
function nested(info, set, expands, selects) {
	const { navigation } = info(set);
	const names = [...new Set(expands.map((path) => path[0]))];
	const inside = (paths, name) => paths.filter((p) => p[0] === name && p.length > 1).map((p) => p.slice(1));
	const own = selects.filter((path) => !(path[0] in navigation)).map((path) => path[0]);
	const expand = names.map((name) => {
		const target = navigation[name]?.set;
		if (!target) throw new ODataError(400, `${set} has no navigation property "${name}"`);
		// "items" alone, or nothing said about it: all its fields
		const inner = nested(info, target, inside(expands, name), selects.some((p) => p[0] === name && p.length === 1)
			? [] : inside(selects, name));
		const options = Object.entries(inner).map(([option, value]) => `${option}=${value}`).join(";");
		return options ? `${name}(${options})` : name;
	});
	return {
		...own.length && !own.includes("*") ? { $select: own.join(",") } : {},
		...expand.length ? { $expand: expand.join(",") } : {}
	};
}

/**
 * @param {import("../../record/metadata.js").ServiceMetadata} outer
 * @param {string} root  the service's address
 * @returns {import("./v4.js").Dialect}
 */
export function v2(outer, root) {
	const info = (set) => {
		if (!outer.sets[set]) throw new ODataError(404, `There is no entity set "${set}"`);
		return outer.sets[set];
	};
	const mapped = (object, change) => Object.fromEntries(Object.entries(object)
		.map(([name, value]) => [name, change(value)]));
	const meta = { ...outer, sets: mapped(outer.sets, (set) => (
		{ ...set, properties: mapped(set.properties, (type) => TYPES[type] ?? type) })) };

	const address = (set, row) => {
		const { keys, properties } = info(set);
		const parts = keys.map((k) => `${keys.length > 1 ? `${k}=` : ""}${encodeURIComponent(literal(row[k], properties[k]))}`);
		return `${root}${set}(${parts.join(",")})`;
	};

	function row(set, json) {
		const { properties, navigation } = info(set);
		const raw = json.d ?? json, out = {};
		for (const [name, value] of Object.entries(raw)) {
			if (name === "__metadata") {
				if (value?.etag) out["@odata.etag"] = value.etag;
			} else if (navigation[name]) {
				if (value?.__deferred) continue;
				const target = navigation[name].set, many = value?.results ?? (Array.isArray(value) ? value : null);
				out[name] = many ? many.map((child) => row(target, child)) : value && row(target, value);
				if (value?.__next) out[`${name}@odata.nextLink`] = value.__next;
			} else out[name] = toInner(value, properties[name]);
		}
		return out;
	}

	/** @returns {any} */
	function wire(set, stored) {
		const { properties, navigation, type } = info(set);
		const uri = address(set, stored), etag = stored["@odata.etag"];
		const out = { __metadata: { id: uri, uri, type, ...etag ? { etag } : {} } };
		for (const [name, value] of Object.entries(stored)) {
			if (name in properties) out[name] = toWire(value, properties[name]);
		}
		for (const [name, { set: target, many }] of Object.entries(navigation)) {
			if (!(name in stored)) out[name] = { __deferred: { uri: `${uri}/${name}` } };
			else if (many) out[name] = { results: stored[name].map((child) => wire(target, child)) };
			else out[name] = stored[name] && wire(target, stored[name]);
		}
		return out;
	}

	/** Orders(guid'...')/items → V4's address, the entity set it leads to, and the property if it names one */
	function path(text) {
		let set, property;
		const steps = segments(decodeURIComponent(text)).map(segment).map(({ name, key }, i) => {
			if (i === 0) set = name;
			else if (set && outer.sets[set]?.navigation[name]) set = outer.sets[set].navigation[name].set;
			else if (outer.sets[set]?.properties[name]) property = name;
			if (!key) return encodeURIComponent(name);
			const { keys, properties } = info(set);
			const values = Object.entries(key).map(([k, raw]) => {
				const field = k.startsWith("#") ? keys[0] : k;
				return `${field}='${keyValue(raw, properties[field]).replace(/'/g, "''")}'`;
			});
			return encodeURIComponent(`${name}(${values.join(",")})`);
		});
		return { path: steps.join("/"), set, property };
	}

	function query(text, set) {
		const given = new Map(text.split("&").filter(Boolean).map((part) => {
			const at = `${part}=`.indexOf("=");
			return [decodeURIComponent(part.slice(0, at)), decodeURIComponent(part.slice(at + 1).replace(/\+/g, " "))];
		}));
		const paths = (option) => split(given.get(option) ?? "", ",").map((p) => p.split("/"));
		const options = given.has("$expand") || given.has("$select") ? nested(info, set, paths("$expand"), paths("$select")) : {};
		for (const [name, value] of given) {
			if (!name.startsWith("$") || ["$expand", "$select", "$format"].includes(name)) continue;
			if (name === "$filter") options.$filter = filter(value);
			else if (name === "$inlinecount") options.$count = String(value === "allpages");
			else if (name === "$count") throw unsupported("$count as an option in OData V2");
			else options[name] = value;
		}
		return Object.entries(options).map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join("&");
	}

	/** What the app sends: no links to other entities, they would be lost */
	function given(set, body) {
		for (const [name, value] of Object.entries(body)) {
			const children = info(set).navigation[name] && [value?.results ?? value].flat();
			if (children?.some((c) => c?.__metadata?.uri)) throw unsupported(`linking ${set}/${name} to an existing entity`);
		}
		const fields = row(set, body);
		delete fields["@odata.etag"];
		return fields;
	}

	return {
		meta,
		headers: { Accept: "application/json", MaxDataServiceVersion: "2.0", DataServiceVersion: "2.0" },
		contentType: "application/json",
		updateMethod: "MERGE",
		count: "$inlinecount=allpages",
		typeOf: (set, field) => info(set).properties[field],
		literal,
		row,
		page: (set, { d }) => ({ rows: (d.results ?? d).map((raw) => row(set, raw)), next: d.__next ?? null }),
		body(set, body) {
			const { properties, navigation } = info(set);
			return Object.fromEntries(Object.entries(body).map(([name, value]) => [name, navigation[name]
				? value.map((child) => this.body(navigation[name].set, child)) : toWire(value, properties[name])]));
		},
		request({ method, url, headers = {}, body }) {
			const at = `${url}?`.indexOf("?");
			const { path: inner, set, property } = path(url.slice(0, at));
			const options = outer.sets[set] ? query(url.slice(at + 1), set) : "";
			const real = (headers["x-http-method"] ?? method).toUpperCase();
			if (real === "PUT") throw unsupported(`PUT ${inner}`);
			return {
				method: real === "MERGE" ? "PATCH" : real, url: options ? `${inner}?${options}` : inner, headers, set, property,
				body: body && outer.sets[set] ? JSON.stringify(given(set, JSON.parse(body))) : body
			};
		},
		answer({ status, headers, body }, { method, set, property }) {
			if (status >= 400) {
				const { code, message } = JSON.parse(body).error;
				const error = { code, message: { lang: "en", value: message } };
				return { status, headers: HEADERS, body: JSON.stringify({ error }) };
			}
			if (method === "PATCH" || method === "DELETE") {
				return { status: 204, headers: { DataServiceVersion: "2.0" }, body: "" };
			}
			if (headers["Content-Type"] === "text/plain") {
				return { status, headers: { "Content-Type": "text/plain", DataServiceVersion: "2.0" }, body };
			}
			const json = body ? JSON.parse(body) : null; // no body: a property or navigation without a value
			let d;
			if (property) d = { [property]: toWire(json?.value ?? null, info(set).properties[property]) };
			else if (!json) d = null;
			else if (Array.isArray(json.value)) {
				const count = json["@odata.count"];
				d = { results: json.value.map((r) => wire(set, r)) };
				if (count !== undefined) d.__count = String(count);
			} else d = wire(set, json);
			return { status: status === 204 ? 200 : status, headers: HEADERS, body: JSON.stringify({ d }) };
		},
		batch: ({ headers, body }) => ({ status: 202, body,
			headers: { "Content-Type": headers["Content-Type"], DataServiceVersion: "2.0" } })
	};
}
