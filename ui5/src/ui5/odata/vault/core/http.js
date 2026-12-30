// The page's XMLHttpRequest and fetch, with some requests answered by us. Everything else goes to
// what was there before: the browser's own, or a packaged app's native HTTP (Capacitor's CapacitorHttp
// also replaces both; its objects cannot be changed or extended, so ours holds one instead).
sap.ui.define([], () => {
	"use strict";

	/**
	 * @typedef {{ method: string, url: string, headers: Record<string, string>, body: any }} HttpRequest  body: text, or
	 *   a file as the app sends it
	 * @typedef {{ status: number, headers: Record<string, string>, body: any }} HttpAnswer  body: text, or a file's bytes
	 *
	 * @callback Handler  decides about one request
	 * @param {HttpRequest} request
	 * @param {() => Promise<HttpAnswer | null>} network  sends it; null when the server cannot be reached
	 * @returns {Promise<HttpAnswer | null>}  null: as if the server could not be reached
	 */

	/** Marks the requests of the vault's own models: its value is the vault's id, and the server never sees it */
	const OWN_HEADER = "x-ui5-odata-vault";
	/** Of a $metadata document the vault answers with */
	const METADATA_HEADERS = { "Content-Type": "application/xml", "OData-Version": "4.0" };

	const EVENTS = ["readystatechange", "loadstart", "progress", "load", "error", "abort", "timeout", "loadend"];

	/** @typedef {{ absolute(url: string): string, handles(url: string): boolean, handle: Handler }} Context */

	const headersIn = (text) => Object.fromEntries((text ?? "").trim().split(/\r?\n/).filter((line) => line.indexOf(":") > 0)
		.map((line) => [line.slice(0, line.indexOf(":")).trim(), line.slice(line.indexOf(":") + 1).trim()]));

	const textOf = (body) => (body instanceof Uint8Array ? new TextDecoder().decode(body) : body);
	const bytesOf = (body) => (typeof body === "string" ? new TextEncoder().encode(body) : body);

	function parsed(text) {
		try {
			return JSON.parse(text);
		} catch {
			return null;
		}
	}

	/** An answer's body as the request wants it @type {Record<string, (body: any, type: string) => any>} */
	const RESPONSES = {
		blob: (body, type) => (body instanceof Blob ? body : new Blob([body], { type })),
		arraybuffer: (body) => (body instanceof ArrayBuffer ? body : bytesOf(body).buffer),
		json: (body) => (typeof body === "string" ? parsed(body) : body)
	};

	class VaultXMLHttpRequest extends EventTarget {
		#native;
		#context;
		/** Set by open() for a request that is ours */
		#request = null;
		#answer = null;
		#state = 0;
		#ended = false;
		#handlers = {};

		/** @param {any} native  an XMLHttpRequest of the page @param {Context} context */
		constructor(native, context) {
			super();
			this.#native = native;
			this.#context = context;
			for (const type of EVENTS) {
				native.addEventListener(type, (e) => { if (!this.#request) this.#emit(type, e); });
			}
		}

		#emit(type, from = {}) {
			const { loaded, total, lengthComputable } = from;
			this.dispatchEvent(new ProgressEvent(type, { loaded, total, lengthComputable }));
		}
		#to(state) {
			this.#state = state;
			this.#emit("readystatechange");
		}

		open(method, url, async = true, ...login) {
			const href = this.#context.absolute(url);
			this.#ended = false;
			this.#answer = null;
			this.#request = async && this.#context.handles(href)
				? { method: method.toUpperCase(), url: href, headers: {}, body: null } : null;
			this.#native.open(method, url, async, ...login);
			if (this.#request) this.#to(1);
		}
		setRequestHeader(name, value) {
			if (this.#request) this.#request.headers[name.toLowerCase()] = value;
			if (name.toLowerCase() !== OWN_HEADER) this.#native.setRequestHeader(name, value);
		}
		send(body = null) {
			if (!this.#request) {
				this.#native.send(body);
				return;
			}
			this.#request.body = body;
			this.#emit("loadstart");
			this.#context.handle(this.#request, () => this.#network(body)).catch((error) => {
				console.error("ui5-odata-vault:", error); // a bug here must not look like an endless request
				return null;
			}).then((answer) => this.#end(answer));
		}
		/** Sends it to the server after all @returns {Promise<HttpAnswer | null>} */
		#network(body) {
			const native = this.#native;
			return new Promise((resolve) => {
				native.addEventListener("loadend", () => {
					const isText = native.responseType === "" || native.responseType === "text";
					resolve(native.status ? { status: native.status, headers: headersIn(native.getAllResponseHeaders()),
						body: isText ? native.responseText : native.response } : null);
				}, { once: true });
				native.send(body);
			});
		}
		#end(answer) {
			if (this.#ended) return; // aborted
			this.#ended = true;
			this.#answer = answer ?? { status: 0, headers: {}, body: "" };
			if (answer) {
				this.#to(2);
				this.#to(3);
			}
			this.#to(4);
			this.#emit(answer ? "load" : "error");
			this.#emit("loadend");
		}
		abort() {
			const isPending = this.#request && this.#state === 1 && !this.#ended;
			this.#ended = true;
			this.#native.abort();
			if (!isPending) return;
			this.#answer = { status: 0, headers: {}, body: "" };
			this.#to(4);
			this.#emit("abort");
			this.#emit("loadend");
			this.#state = 0;
		}

		get readyState() { return this.#request ? this.#state : this.#native.readyState; }
		get status() { return this.#request ? this.#answer?.status ?? 0 : this.#native.status; }
		get statusText() { return this.#request ? "" : this.#native.statusText; }
		get responseURL() {
			if (!this.#request) return this.#native.responseURL;
			return this.#answer?.status ? this.#request.url : "";
		}
		get responseText() { return this.#request ? textOf(this.#answer?.body ?? "") : this.#native.responseText; }
		get response() {
			if (!this.#request) return this.#native.response;
			if (!this.#answer) return this.responseType === "json" ? null : "";
			const convert = RESPONSES[this.responseType];
			return convert ? convert(this.#answer.body, this.getResponseHeader("content-type") ?? "") : this.#answer.body;
		}
		get responseXML() {
			if (!this.#request) return this.#native.responseXML;
			const isXml = /xml/i.test(this.getResponseHeader("content-type") ?? "");
			return isXml ? new DOMParser().parseFromString(this.responseText, "application/xml") : null;
		}
		getResponseHeader(name) {
			if (!this.#request) return this.#native.getResponseHeader(name);
			const wanted = name.toLowerCase();
			return Object.entries(this.#answer?.headers ?? {}).find(([n]) => n.toLowerCase() === wanted)?.[1] ?? null;
		}
		getAllResponseHeaders() {
			if (!this.#request) return this.#native.getAllResponseHeaders();
			return Object.entries(this.#answer?.headers ?? {}).map(([n, v]) => `${n.toLowerCase()}: ${v}\r\n`).join("");
		}
		overrideMimeType(type) { this.#native.overrideMimeType(type); }
		get responseType() { return this.#native.responseType; }
		set responseType(type) { this.#native.responseType = type; }
		get timeout() { return this.#native.timeout; }
		set timeout(ms) { this.#native.timeout = ms; }
		get withCredentials() { return this.#native.withCredentials; }
		set withCredentials(on) { this.#native.withCredentials = on; }
		get upload() { return this.#native.upload; }

		/** onload and the others: one handler each, as an attribute */
		static {
			for (const type of EVENTS) {
				Object.defineProperty(this.prototype, `on${type}`, {
					configurable: true,
					get() { return this.#handlers[type]?.handler ?? null; },
					set(handler) { this.#handle(type, handler); }
				});
			}
			["UNSENT", "OPENED", "HEADERS_RECEIVED", "LOADING", "DONE"].forEach((name, value) => {
				Object.defineProperty(this, name, { value });
				Object.defineProperty(this.prototype, name, { value });
			});
		}
		#handle(type, handler) {
			if (this.#handlers[type]) this.removeEventListener(type, this.#handlers[type].listener);
			delete this.#handlers[type];
			if (typeof handler !== "function") return;
			const listener = (e) => handler.call(this, e);
			this.#handlers[type] = { handler, listener };
			this.addEventListener(type, listener);
		}
	}

	/** An uploaded file is no text, whatever its type is @param {Request} request */
	function bodyIn(request) {
		if (request.method === "GET" || request.method === "HEAD") return null;
		return request.method === "PUT" ? request.clone().blob() : request.clone().text();
	}

	/** @param {typeof fetch} send  the page's own @param {Context} context @returns {typeof fetch} */
	const fetchWith = (send, { absolute, handles, handle }) => async (input, init) => {
		const isRequest = typeof input === "object" && "url" in input, url = absolute(isRequest ? input.url : String(input));
		if (!handles(url)) return send(input, init);
		const request = new Request(isRequest ? input : url, init), { method } = request;
		let real = null, seen = null;
		const network = async () => {
			try {
				real = await send(request);
			} catch (error) {
				if (request.signal.aborted) throw error;
				return null;
			}
			seen = { status: real.status, headers: Object.fromEntries(real.headers), body: await real.clone().text() };
			return seen;
		};
		const asked = { method, url, headers: Object.fromEntries(request.headers), body: await bodyIn(request) };
		const answer = await handle(asked, network);
		if (!answer) throw new TypeError("Failed to fetch");
		if (real && answer === seen) return real;
		const { status, headers, body } = answer;
		return new Response(status === 204 ? null : body, { status, headers });
	};

	/**
	 * @param {any} scope  the window
	 * @param {{ handles(url: string): boolean, handle: Handler }} options
	 * @returns {() => void}  puts back what was there
	 */
	function wrapHttp(scope, options) {
		const { XMLHttpRequest: Native, fetch: nativeFetch } = scope;
		const absolute = (url) => new URL(url, scope.document?.baseURI ?? scope.location?.href).href;
		const context = { absolute, ...options }, wrappedFetch = fetchWith(nativeFetch.bind(scope), context);
		const Wrapped = class XMLHttpRequest extends VaultXMLHttpRequest {
			constructor() {
				super(new Native(), context);
			}
		};
		scope.XMLHttpRequest = Wrapped;
		scope.fetch = wrappedFetch;
		return () => {
			if (scope.XMLHttpRequest === Wrapped) scope.XMLHttpRequest = Native;
			if (scope.fetch === wrappedFetch) scope.fetch = nativeFetch;
		};
	}

	return { OWN_HEADER, METADATA_HEADERS, wrapHttp };
});
