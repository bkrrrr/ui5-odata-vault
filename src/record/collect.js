// The OData data an app read while it was recorded, as rows per entity set: what a mock server
// needs to answer the same reads again (the UI5 tooling mock server reads one <EntitySet>.json each).
//
//   const data = new DataCollector();
//   data.manifest(url, manifestJson);          // every app manifest the page loads: its OData services
//   data.exchange({ method, url, status, requestType, body, responseType, response });  // every HTTP exchange
//   data.result();                              // { services: [{ app, dataSource, url, metadata, sets, ... }] }
//
// The rows are the state before the recording changed anything: the first value seen of a field
// wins, and entities that first show up in the answer to a change (a create, an action) are left
// out, since the scenario creates them itself. Fields first seen after an entity was changed are
// kept but reported (`afterChange`): their value may already be the changed one.

import { pairBatch } from "./batch.js";
import { parseMetadata } from "./metadata.js";
import { rowsOf } from "./rows.js";

/**
 * @typedef {object} RecordedService
 * @property {string | null} app  the app (manifest sap.app.id) that declares the service
 * @property {string | null} dataSource  its dataSource name in the manifest (e.g. "mainService")
 * @property {string | null} localUri  the manifest's settings.localUri (where its metadata.xml belongs)
 * @property {string} url  the service root, absolute, ending in "/"
 * @property {"2.0" | "4.0" | null} version
 * @property {string | null} metadata  the $metadata document as the service sent it
 * @property {Record<string, string>} annotations  annotation dataSource name → document (backend annotation files)
 * @property {Record<string, object[]>} sets  entity set → rows, sorted by key
 * @property {Record<string, string[]>} personal  entity set → fields that hold personal data (from the metadata)
 * @property {{ set: string, key: string, fields: string[] }[]} afterChange
 * @property {RecordedAction[]} actions  what each action did, for a mock server that cannot know it
 *
 * @typedef {object} RecordedAction
 * @property {string} name  the action, function or function import
 * @property {string} set  the entity set it acts on
 * @property {boolean} bound  the mock server calls it in <set>.js (else in EntityContainer.js)
 * @property {string[]} keys  the set's key fields (V2 function imports pass them as parameters)
 * @property {boolean} returns  it answers with the entity (else with nothing)
 * @property {Record<string, unknown>} effects  the fields it set, to the same value each time it was seen
 * @property {number} calls  how often it was called; `seen`: how often its entity was read afterwards
 * @property {number} seen
 */

const isOData = (type = "OData") => type === "OData";
const bare = (url) => url.split(/[?#]/)[0];

function relative(url, root) {
	const { href } = new URL(url, root);
	return href.startsWith(root) ? href.slice(root.length) : url;
}

/** Entity set → its fields with personal data, for the sets that have rows and such fields. */
const personalOf = (meta, sets) => Object.fromEntries(Object.keys(sets)
	.map((name) => [name, meta.sets[name]?.personal ?? []]).filter(([, fields]) => fields.length));

function resultOf(url, { app, dataSource, localUri, version, metadata, annotations, exchanges }) {
	const known = { app, dataSource, localUri, url, metadata, annotations: { ...annotations } };
	if (!metadata) return { ...known, version, sets: {}, afterChange: [], actions: [], personal: {} };
	const meta = parseMetadata(metadata), rows = rowsOf(meta, exchanges);
	return { ...known, version: meta.version, ...rows, personal: personalOf(meta, rows.sets) };
}

const declaredServices = (dataSources) => Object.entries(dataSources)
	.filter(([, { uri, type }]) => uri && isOData(type))
	.map(([dataSource, { uri, settings: { localUri = null, odataVersion = null, annotations = [] } = {} }]) => (
		{ dataSource, uri, localUri, version: odataVersion, annotations }));
const annotationFiles = (dataSources, names) => names.map((name) => [name, dataSources[name]])
	.filter(([, source]) => source?.type === "ODataAnnotation");

/**
 * @typedef {object} Exchange
 * @property {string} method
 * @property {string} url
 * @property {number} status
 * @property {string | null} [requestType]
 * @property {string | null} [body]
 * @property {string | null} [responseType]
 * @property {string | null} [response]
 */

export class DataCollector {
	constructor() {
		/**
		 * service root → what is known of it and its exchanges, in order
		 * @type {Map<string, { app: string | null, dataSource: string | null, localUri: string | null,
		 *   version: string | null, metadata: string | null, annotations: Record<string, string>,
		 *   annotationUrls: Map<string, string>, exchanges: any[] }>}
		 */
		this.services = new Map();
	}

	/**
	 * An app manifest the page loaded: its OData dataSources become services to record.
	 * @param {string} url  where the manifest came from (dataSource URIs are relative to it)
	 * @param {object} manifest
	 */
	manifest(url, manifest) {
		const { id: app = null, dataSources = {} } = manifest?.["sap.app"] ?? {};
		for (const { uri, annotations, ...info } of declaredServices(dataSources)) {
			// the launchpad loads every tile's manifest: the first app that declares a service keeps it
			const service = this.#serviceAt(new URL(uri, url).href, { app, ...info });
			for (const [name, file] of annotationFiles(dataSources, annotations)) {
				service.annotationUrls.set(bare(new URL(file.uri, url).href), name);
			}
		}
	}

	/**
	 * A service to record without a manifest (e.g. one the page called directly).
	 * @param {string} url  the service root
	 */
	service(url, { app = null, dataSource = null, localUri = null } = {}) {
		return this.#serviceAt(url, { app, dataSource, localUri, version: null });
	}

	#serviceAt(url, info) {
		const root = bare(url).replace(/\/?$/, "/");
		if (!this.services.has(root)) {
			const empty = { metadata: null, annotations: {}, annotationUrls: new Map(), exchanges: [] };
			this.services.set(root, { ...info, ...empty });
		}
		return this.services.get(root);
	}

	/** The service a URL belongs to, and the path after its root. */
	#find(url) {
		const root = [...this.services.keys()].filter((r) => `${bare(url)}/`.startsWith(r))
			.sort((a, b) => b.length - a.length)[0];
		return root ? { root, service: this.services.get(root), path: url.slice(root.length) } : null;
	}

	/**
	 * One HTTP exchange of the page. Exchanges of no known service are ignored, except annotation files.
	 * @param {Exchange} exchange
	 */
	exchange(exchange) {
		const { url, status, response } = exchange;
		if (status === 200 && response) this.#annotation(bare(url), response);
		// a service no manifest declared (or whose manifest came from the cache): known by its $batch or $metadata
		const own = /^(.*\/)\$(?:batch|metadata)(?:[?#]|$)/.exec(url);
		if (own && !this.#find(url)) this.service(own[1]);
		const found = this.#find(url);
		if (found && status < 300 && response != null) this.#keep(found, exchange);
	}

	/** @param {any} found @param {Exchange} exchange */
	#keep({ service, root, path }, { method, status, requestType, body, responseType, response }) {
		const resource = bare(path);
		if (resource === "$metadata") service.metadata ??= response;
		else if (resource !== "$batch") service.exchanges.push({ method, path, status, response });
		else {
			const pairs = pairBatch({ contentType: requestType, body }, { contentType: responseType, body: response });
			service.exchanges.push(...pairs.map((pair) => ({ ...pair, path: relative(pair.url, root) })));
		}
	}

	#annotation(url, document) {
		for (const { annotationUrls, annotations } of this.services.values()) {
			if (annotationUrls.has(url)) annotations[annotationUrls.get(url)] ??= document;
		}
	}

	/** Roots of services that were used but whose $metadata was not seen (the browser had it cached). */
	missingMetadata() {
		return [...this.services].filter(([, s]) => s.exchanges.length && !s.metadata).map(([root]) => root);
	}

	/**
	 * What was recorded, per service: rows per entity set, ready for <EntitySet>.json files.
	 * @returns {{ services: RecordedService[] }}
	 */
	result() {
		const used = [...this.services].filter(([, { exchanges }]) => exchanges.length);
		return { services: used.map(([url, service]) => resultOf(url, service)) };
	}
}
