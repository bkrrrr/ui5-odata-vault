// The way to the server: the vault's own requests, and those of UI5's models that work for it.

import { v2 } from "./dialect/v2.js";
import { v4 } from "./dialect/v4.js";
import { ODataError } from "./errors.js";
import { OWN_HEADER } from "./http.js";
import { fromBase64, toBase64 } from "./media.js";
import { fromV2, fromV4 } from "./metadata.js";

/**
 * @typedef {import("./Service.js").Service} Service
 * @typedef {import("./dialect/v4.js").Dialect} Dialect
 * @typedef {import("./sync/send.js").Failure} Failure
 * @typedef {import("./sync/requests.js").ChangeRequest} ChangeRequest
 *
 * @typedef {object} Models
 * @property {(options: { serviceUrl: string, version: string, headers: Record<string, string> }) => Promise<any>}
 *   requestMetadata  a service's metadata, as UI5 has it
 * @property {(options: { serviceUrl: string, version: string, headers: Record<string, string> }) => Connection} connect
 * @property {(value: any, type: string, version: string) => string} formatLiteral  a key's value in a URL
 *
 * @typedef {object} Connection  one of UI5's models, to send changes
 * @property {(requests: ChangeRequest[], headers: Record<string, string>) =>
 *   Promise<{ rows?: any[], error?: Failure, failure?: Failure }>} send  error: of a change; failure: of all, before
 *   the service looked at them
 * @property {() => void} close
 *
 * @typedef {object} RequestOptions
 * @property {string} [method]
 * @property {Record<string, string>} [headers]
 * @property {string | Uint8Array<ArrayBuffer>} [body]
 */

const ROW_HEADERS = { "Content-Type": "application/json", "OData-Version": "4.0" };
export const METADATA_HEADERS = { "Content-Type": "application/xml", "OData-Version": "4.0" };
/** How long a server may take to say that it is there, in milliseconds */
const REACH_TIMEOUT = 5000;
/** The server or the way to it has a problem, not the change: try again later */
const LATER = new Set([401, 408, 429, 502, 503, 504]);
/** The requests as a whole were refused because of what is in them: wrong, or too big */
const OF_CHANGE = new Set([400, 413]);
const TOKEN = "X-CSRF-Token";

let remotes = 0;

/** What the service says in an error @param {string} text  its answer */
function messageOf(text) {
	try {
		const { message } = JSON.parse(text).error;
		return message.value ?? message; // V2 has it with a language
	} catch {
		return null;
	}
}

const unreachable = (message) => new ODataError(0, `The server cannot be reached (${message})`);
const later = ({ status, message }) => (status ? new ODataError(status, message) : unreachable(message));

/**
 * What the changes were refused for; anything else ends the sync.
 * @param {{ error?: Failure, failure?: Failure }} problems
 */
function refusal({ error, failure }) {
	if (failure && !OF_CHANGE.has(failure.status)) throw later(failure);
	if (error && LATER.has(error.status)) throw later(error);
	return failure ?? error;
}

export class Remote {
	#send;
	#headers;
	#models;
	#onReached;
	#ownHeaders = { [OWN_HEADER]: String(++remotes) };
	/** By service root and $metadata text @type {Map<string, Dialect>} */
	#dialects = new Map();
	/** The $metadata that UI5's model is about to read, by the service's root */
	#documents = new Map();
	/** The rows that UI5's model is about to change, by address: as they are stored, with the version they had */
	#rows = new Map();
	/** The security tokens (CSRF) by service root @type {Map<string, string | null>} */
	#tokens = new Map();

	/**
	 * @param {object} options
	 * @param {typeof fetch} options.send  the page's own fetch
	 * @param {() => Record<string, string> | Promise<Record<string, string>>} options.headers
	 * @param {Models} options.models
	 * @param {(isReached: boolean) => void} options.onReached
	 */
	constructor({ send, headers, models, onReached }) {
		this.#send = send;
		this.#headers = headers;
		this.#models = models;
		this.#onReached = onReached;
	}

	// ---------- requests of the vault ----------

	/** @param {{ data: { dialect: Dialect } | null }} service @param {string} url @param {RequestOptions} [options] */
	async #raw({ data }, url, { headers, ...options } = {}) {
		const all = { ...data?.dialect.headers, ...headers, ...await this.#headers() };
		try {
			const response = await this.#send(url, { ...options, headers: all, credentials: "include" });
			this.#onReached(true);
			return response;
		} catch (error) {
			this.#onReached(false);
			throw unreachable(error.message);
		}
	}

	/** Whether the server can be reached right now */
	async isThere({ root }) {
		const signal = AbortSignal.timeout(REACH_TIMEOUT);
		const options = { method: "HEAD", headers: await this.#headers(), credentials: /** @type {const} */ ("include"), signal };
		const isThere = await this.#send(root, options).then(() => true, () => false);
		this.#onReached(isThere);
		return isThere;
	}

	async text(service, url) {
		const response = await this.#raw(service, url), text = await response.text();
		if (response.ok) return text;
		throw new ODataError(response.status, messageOf(text) || response.statusText || `HTTP ${response.status}`);
	}

	async metadata({ root }) {
		const response = await this.#raw({ data: null }, `${root}$metadata`, { headers: { Accept: "application/xml" } });
		if (response.ok) return response.text();
		throw new ODataError(response.status, response.statusText || `HTTP ${response.status}`);
	}

	/** @returns {Promise<import("./media.js").Medium | null | undefined>}  null: there is none; undefined: refused */
	async file(service, path) {
		const url = `${service.root}${path}`, response = await this.#raw(service, url, { headers: { Accept: "*/*" } });
		if (response.status === 204) return null;
		if (!response.ok) { // one broken image must not keep all other data from the device
			console.warn(`ui5-odata-vault: ${url} is not kept: HTTP ${response.status}`);
			return undefined;
		}
		const type = response.headers.get("Content-Type") ?? "application/octet-stream";
		return { type, data: toBase64(new Uint8Array(await response.arrayBuffer())) };
	}

	async #fetchToken(service) {
		const response = await this.#raw(service, service.root, { method: "HEAD", headers: { [TOKEN]: "Fetch" } });
		this.#tokens.set(service.root, response.headers.get(TOKEN));
	}

	/** A request that changes something, with the security token @param {RequestOptions} options */
	async #change(service, path, options, isRepeated = false) {
		const token = this.#tokens.get(service.root), headers = { ...options.headers, ...token && { [TOKEN]: token } };
		const response = await this.#raw(service, `${service.root}${path}`, { ...options, headers });
		if (isRepeated || response.status !== 403 || !/required/i.test(response.headers.get(TOKEN) ?? "")) return response;
		await this.#fetchToken(service); // it was too old
		return this.#change(service, path, options, true);
	}

	async #putFile(service, path, medium, etag) {
		const response = await this.#change(service, path, {
			method: medium ? "PUT" : "DELETE", ...medium && { body: fromBase64(medium.data) },
			headers: { ...medium && { "Content-Type": medium.type }, ...etag && { "If-Match": etag } }
		});
		if (response.ok) return { etag: response.headers.get("ETag") };
		const { status } = response, error = { status, message: messageOf(await response.text()) ?? `HTTP ${status}` };
		if (LATER.has(status)) throw later(error);
		return { error };
	}

	async #readRow(service, path) {
		const response = await this.#raw(service, `${service.root}${path}`);
		if (response.status === 404) return null;
		const { status } = response, text = await response.text();
		if (!response.ok) throw new ODataError(status, messageOf(text) ?? `HTTP ${status}`);
		return text ? JSON.parse(text) : null;
	}

	// ---------- UI5's models ----------

	/** A request of one of UI5's models that work for the vault @param {{ root: string }} service */
	async answerOwn({ root }, { method, url }, network) {
		if (url.startsWith(`${root}$metadata`)) {
			return { status: 200, headers: METADATA_HEADERS, body: this.#documents.get(root) };
		}
		const row = method === "GET" && this.#rows.get(decodeURIComponent(url));
		if (row) return { status: 200, headers: ROW_HEADERS, body: JSON.stringify(row) };
		const result = await network();
		this.#onReached(!!result);
		return result;
	}

	/** How a service talks, by its $metadata @returns {Promise<Dialect>} */
	async dialectOf(root, metadata) {
		const id = `${root}|${metadata}`;
		if (!this.#dialects.has(id)) {
			for (const old of this.#dialects.keys()) if (old.startsWith(`${root}|`)) this.#dialects.delete(old);
			this.#dialects.set(id, await this.#readDialect(root, metadata));
		}
		return /** @type {Dialect} */ (this.#dialects.get(id));
	}

	async #readDialect(root, metadata) {
		const version = /<(?:\w+:)?Edmx\s[^>]*Version="4/.test(metadata) ? "4.0" : "2.0";
		const literal = (value, type) => this.#models.formatLiteral(value, type, version);
		this.#documents.set(root, metadata);
		const raw = await this.#models.requestMetadata({ serviceUrl: root, version, headers: this.#ownHeaders });
		return version === "4.0" ? v4(fromV4(raw), literal) : v2(fromV2(raw), root, literal);
	}

	/**
	 * What a sync needs. Asks the server first: before anything is marked as sent.
	 * @param {Service} service
	 * @returns {Promise<import("./sync/send.js").Server & { close(): void }>}
	 */
	async connect(service) {
		const { root, metadata, data } = service, version = data?.meta.version ?? "4.0";
		await this.#fetchToken(service);
		this.#documents.set(root, metadata);
		const connection = this.#models.connect({ serviceUrl: root, version, headers: this.#ownHeaders });
		return {
			close: () => connection.close(),
			send: (requests) => this.#sendWith(connection, service, requests),
			read: (path) => this.#readRow(service, path),
			file: (path) => this.file(service, path),
			putFile: (path, medium, etag) => this.#putFile(service, path, medium, etag)
		};
	}

	/** @param {Connection} connection @param {Service} service @param {ChangeRequest[]} requests */
	async #sendWith(connection, { root, data }, requests) {
		const headers = { ...await this.#headers(), ...this.#ownHeaders };
		for (const { path, etag, row } of requests.filter((r) => r.row)) {
			this.#rows.set(decodeURIComponent(`${root}${path}`), { ...row, ...etag && { "@odata.etag": etag } });
		}
		const { rows, ...problems } = await connection.send(requests, headers);
		this.#rows.clear();
		const error = refusal(problems);
		if (error) return { error };
		return { rows: rows?.map((row, i) => row && data.dialect.row(requests[i].set, row)) };
	}
}
