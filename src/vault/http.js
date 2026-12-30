// The page's XMLHttpRequest and fetch, with some requests answered by us. Everything else goes to
// what was there before: the browser's own, or a packaged app's native HTTP (Capacitor's CapacitorHttp
// also replaces both; its objects cannot be changed or extended, so ours holds one instead).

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
export const OWN_HEADER = "x-ui5-odata-vault";

const EVENTS = ["readystatechange", "loadstart", "progress", "load", "error", "abort", "timeout", "loadend"];

/**
 * @param {any} scope  the window
 * @param {{ handles(url: string): boolean, handle: Handler }} options
 * @returns {() => void}  puts back what was there
 */
export function wrapHttp(scope, { handles, handle }) {
	const { XMLHttpRequest: Native, fetch: nativeFetch } = scope;
	const absolute = (url) => new URL(url, scope.document?.baseURI ?? scope.location?.href).href;

	class VaultXMLHttpRequest extends EventTarget {
		#native = new Native();
		#request = null; // set by open() for a request that is ours
		#answer = null;
		#state = 0;
		#ended = false;
		#handlers = {};

		constructor() {
			super();
			for (const type of EVENTS) {
				this.#native.addEventListener(type, (e) => { if (!this.#request) this.#emit(type, e); });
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
			const href = absolute(url);
			this.#ended = false;
			this.#answer = null;
			this.#request = async && handles(href)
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
			handle(this.#request, () => this.#network(body)).catch((error) => {
				console.error("ui5-odata-vault:", error); // a bug here must not look like an endless request
				return null;
			}).then((answer) => this.#end(answer));
		}
		/** Sends it to the server after all */
		#network(body) {
			return new Promise((resolve) => {
				const native = this.#native;
				native.addEventListener("loadend", () => {
					if (!native.status) return resolve(null);
					const headers = {};
					for (const line of (native.getAllResponseHeaders() ?? "").trim().split(/\r?\n/)) {
						const colon = line.indexOf(":");
						if (colon > 0) headers[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
					}
					const isText = native.responseType === "" || native.responseType === "text";
					const answer = isText ? native.responseText : native.response;
					return resolve({ status: native.status, headers, body: answer });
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
			const pending = this.#request && this.#state === 1 && !this.#ended;
			this.#ended = true;
			this.#native.abort();
			if (!pending) return;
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
		get responseText() {
			if (!this.#request) return this.#native.responseText;
			const body = this.#answer?.body ?? "";
			return body instanceof Uint8Array ? new TextDecoder().decode(body) : body;
		}
		get response() {
			if (!this.#request) return this.#native.response;
			const body = this.#answer?.body ?? "";
			if (this.#answer && this.responseType === "blob" && !(body instanceof Blob)) {
				return new Blob([body], { type: this.getResponseHeader("content-type") ?? "" });
			}
			if (this.#answer && this.responseType === "arraybuffer" && !(body instanceof ArrayBuffer)) {
				return (typeof body === "string" ? new TextEncoder().encode(body) : body).buffer;
			}
			if (this.responseType !== "json" || typeof body !== "string") return body;
			try {
				return JSON.parse(body);
			} catch {
				return null;
			}
		}
		get responseXML() {
			if (!this.#request) return this.#native.responseXML;
			const xml = /xml/i.test(this.getResponseHeader("content-type") ?? "");
			return xml ? new DOMParser().parseFromString(this.responseText, "application/xml") : null;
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
					set(handler) {
						if (this.#handlers[type]) this.removeEventListener(type, this.#handlers[type].listener);
						delete this.#handlers[type];
						if (typeof handler !== "function") return;
						const listener = (e) => handler.call(this, e);
						this.#handlers[type] = { handler, listener };
						this.addEventListener(type, listener);
					}
				});
			}
			["UNSENT", "OPENED", "HEADERS_RECEIVED", "LOADING", "DONE"].forEach((name, value) => {
				Object.defineProperty(this, name, { value });
				Object.defineProperty(this.prototype, name, { value });
			});
		}
	}

	async function vaultFetch(input, init) {
		const isRequest = typeof input === "object" && "url" in input;
		const url = absolute(isRequest ? input.url : String(input));
		if (!handles(url)) return nativeFetch.call(scope, input, init);
		const request = new Request(isRequest ? input : url, init);
		const { method, headers } = request;
		// an uploaded file is no text, whatever its type is
		const body = method === "GET" || method === "HEAD" ? null
			: await (method === "PUT" ? request.clone().blob() : request.clone().text());
		let real = null, seen = null;
		const network = async () => {
			try {
				real = await nativeFetch.call(scope, request);
			} catch (error) {
				if (request.signal.aborted) throw error;
				return null;
			}
			seen = { status: real.status, headers: Object.fromEntries(real.headers), body: await real.clone().text() };
			return seen;
		};
		const answer = await handle({ method, url, headers: Object.fromEntries(headers), body }, network);
		if (!answer) throw new TypeError("Failed to fetch");
		if (answer === seen) return real;
		const { status, headers: answered } = answer;
		return new Response(status === 204 ? null : answer.body, { status, headers: answered });
	}

	scope.XMLHttpRequest = VaultXMLHttpRequest;
	scope.fetch = vaultFetch;
	return () => {
		if (scope.XMLHttpRequest === VaultXMLHttpRequest) scope.XMLHttpRequest = Native;
		if (scope.fetch === vaultFetch) scope.fetch = nativeFetch;
	};
}
