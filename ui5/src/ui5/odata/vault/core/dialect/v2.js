// OData V2 ↔ V4: the app and the server speak V2, the stored rows and the engine V4.
sap.ui.define(["../errors", "./v2Url", "./v2Values"], (Errors, V2Url, V2Values) => {
	"use strict";

	const { ODataError, unsupported } = Errors;
	const { pathOf, queryOf } = V2Url;
	const { TYPES, duration, toInner, toWire } = V2Values;

	const HEADERS = { "Content-Type": "application/json;charset=utf-8", DataServiceVersion: "2.0" };
	const VERSION = { DataServiceVersion: "2.0" };

	const mapped = (object, change) => Object.fromEntries(Object.entries(object)
		.map(([name, value]) => [name, change(value)]));
	const listIn = (value) => (Array.isArray(value) ? value : value?.results);

	function errorOf(body) {
		const { code, message } = JSON.parse(body).error;
		return JSON.stringify({ error: { code, message: { lang: "en", value: message } } });
	}

	/** @implements {Dialect} */
	class V2Dialect {
		#sets;
		#root;
		#formatValue;
		headers = { Accept: "application/json", MaxDataServiceVersion: "2.0", ...VERSION };
		count = "$inlinecount=allpages";

		/** @param {ServiceInfo} service @param {string} root @param {Dialect["literal"]} formatValue */
		constructor(service, root, formatValue) {
			this.#sets = service.sets;
			this.#root = root;
			this.#formatValue = formatValue;
			/** @type {ServiceInfo} */
			this.meta = { ...service, sets: mapped(service.sets, (set) => (
				{ ...set, properties: mapped(set.properties, (type) => TYPES[type] ?? type) })) };
		}

		#info(set) {
			if (!this.#sets[set]) throw new ODataError(404, `There is no entity set "${set}"`);
			return this.#sets[set];
		}

		typeOf(set, field) {
			return this.#info(set).properties[field];
		}

		literal(value, type) {
			return this.#formatValue(type === "Edm.Time" ? duration(value) : value, type);
		}

		// ---------- V2 → V4 ----------

		/** @returns {any} */
		row(set, json) {
			const { properties, navigation } = this.#info(set), { __metadata: metadata, ...raw } = json.d ?? json;
			const fields = Object.entries(raw).flatMap(([name, value]) => (navigation[name]
				? this.#nestedRows(navigation[name].set, name, value) : [[name, toInner(value, properties[name])]]));
			return { ...metadata?.etag && { "@odata.etag": metadata.etag }, ...Object.fromEntries(fields) };
		}

		/** @returns {[string, any][]} */
		#nestedRows(set, name, value) {
			if (value?.__deferred) return [];
			const list = listIn(value);
			if (!list) return [[name, value && this.row(set, value)]];
			const rows = list.map((child) => this.row(set, child));
			return [[name, rows], ...value.__next ? [/** @type {[string, any]} */ ([`${name}@odata.nextLink`, value.__next])] : []];
		}

		page(set, { d }) {
			return { rows: (d.results ?? d).map((raw) => this.row(set, raw)), next: d.__next ?? null };
		}

		request({ method, url, headers = {}, body }) {
			const at = `${url}?`.indexOf("?"), { path, set, property } = pathOf(this.#sets, url.slice(0, at));
			const isKnown = !!this.#sets[set], query = isKnown ? queryOf(this.#sets, set, url.slice(at + 1)) : "";
			const real = (headers["x-http-method"] ?? method).toUpperCase();
			if (real === "PUT") throw unsupported(`PUT ${path}`);
			return {
				method: real === "MERGE" ? "PATCH" : real, url: query ? `${path}?${query}` : path, headers, set, property,
				body: body && isKnown ? JSON.stringify(this.#given(set, JSON.parse(body))) : body
			};
		}

		/** What the app sends: no links to other entities, they would be lost */
		#given(set, body) {
			const { navigation } = this.#info(set);
			const isLink = ([name, value]) => navigation[name]
				&& [listIn(value) ?? value].flat().some((child) => child?.__metadata?.uri);
			const link = Object.entries(body).find(isLink);
			if (link) throw unsupported(`linking ${set}/${link[0]} to an existing entity`);
			const fields = this.row(set, body);
			delete fields["@odata.etag"];
			return fields;
		}

		// ---------- V4 → V2 ----------

		/** What a change sends */
		body(set, body) {
			const { properties, navigation } = this.#info(set);
			return Object.fromEntries(Object.entries(body).map(([name, value]) => [name, navigation[name]
				? value.map((child) => this.body(navigation[name].set, child)) : toWire(value, properties[name])]));
		}

		#address(set, row) {
			const { keys, properties } = this.#info(set);
			const values = keys.map((k) => encodeURIComponent(this.literal(row[k], properties[k])));
			const parts = keys.length > 1 ? values.map((value, i) => `${keys[i]}=${value}`) : values;
			return `${this.#root}${set}(${parts.join(",")})`;
		}

		/** @returns {any} */
		#wire(set, stored) {
			const { properties, navigation, type } = this.#info(set), uri = this.#address(set, stored);
			const etag = stored["@odata.etag"];
			const fields = Object.entries(stored).filter(([name]) => name in properties)
				.map(([name, value]) => [name, toWire(value, properties[name])]);
			const nested = Object.entries(navigation).map(([name, { set: target }]) => [name, name in stored
				? this.#wireNested(target, stored[name]) : { __deferred: { uri: `${uri}/${name}` } }]);
			const __metadata = { id: uri, uri, type, ...etag && { etag } };
			return { __metadata, ...Object.fromEntries([...fields, ...nested]) };
		}

		#wireNested(set, value) {
			if (Array.isArray(value)) return { results: value.map((child) => this.#wire(set, child)) };
			return value && this.#wire(set, value);
		}

		/** The content of an answer; without a body: a property or navigation without a value */
		#content(json, { set, property }) {
			if (property) return { [property]: toWire(json?.value ?? null, this.#info(set).properties[property]) };
			if (!Array.isArray(json?.value)) return json && this.#wire(set, json);
			const count = json["@odata.count"], results = json.value.map((row) => this.#wire(set, row));
			return { results, ...count !== undefined && { __count: String(count) } };
		}

		answer({ status, headers, body }, request) {
			if (status >= 400) return { status, headers: HEADERS, body: errorOf(body) };
			if (request.method === "PATCH" || request.method === "DELETE") return { status: 204, headers: VERSION, body: "" };
			if (headers["Content-Type"] === "text/plain") {
				return { status, headers: { "Content-Type": "text/plain", ...VERSION }, body };
			}
			const d = this.#content(body ? JSON.parse(body) : null, request);
			return { status: status === 204 ? 200 : status, headers: HEADERS, body: JSON.stringify({ d }) };
		}

		batch({ headers, body }) {
			return { status: 202, headers: { "Content-Type": headers["Content-Type"], ...VERSION }, body };
		}
	}

	/**
	 * @param {ServiceInfo} service
	 * @param {string} root  the service's address
	 * @param {Dialect["literal"]} formatValue  UI5's
	 * @returns {Dialect}
	 */
	const v2 = (service, root, formatValue) => new V2Dialect(service, root, formatValue);

	return v2;
});
