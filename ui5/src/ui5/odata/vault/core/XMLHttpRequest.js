// An XMLHttpRequest whose requests the vault may answer; all others go to the one it holds. That may be a packaged
// app's native one (Capacitor's CapacitorHttp), whose objects cannot be changed or extended.
sap.ui.define(["./headers"], (OurHeaders) => {
	"use strict";

	const { OWN_HEADER } = OurHeaders;

	/** @typedef {{ absolute(url: string): string, handles(url: string): boolean, handle: Handler }} Context */

	const EVENTS = ["readystatechange", "loadstart", "progress", "load", "error", "abort", "timeout", "loadend"];

	const NONE = { status: 0, headers: {}, body: "" };

	const textOf = (body) => (typeof body === "string" ? body : new TextDecoder().decode(body));

	function parsed(text) {
		try {
			return JSON.parse(text);
		} catch {
			return null; // as the browser's own
		}
	}

	/** The body as the request wants it @type {Record<string, (body: any, type: string) => any>} */
	const RESPONSES = {
		"": textOf,
		text: textOf,
		json: (body) => parsed(textOf(body)),
		blob: (body, type) => new Blob([body], { type }),
		arraybuffer: (body) => (typeof body === "string" ? new TextEncoder().encode(body) : body).buffer
	};

	class VaultXMLHttpRequest extends EventTarget {
		#native;
		#context;
		/** Set by open() for a request that is ours */
		#request = null;
		#answer = NONE;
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
			this.#answer = NONE;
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
				console.error("ui5-odata-vault:", error); // else the app would wait for ever
				return null;
			}).then((answer) => this.#end(answer));
		}
		/** Sends it to the server after all @returns {Promise<HttpAnswer | null>} */
		#network(body) {
			const native = this.#native;
			return new Promise((resolve) => {
				native.addEventListener("loadend", () => {
					resolve(native.status ? { ...NONE, status: native.status, response: native } : null);
				}, { once: true });
				native.send(body);
			});
		}
		#end(answer) {
			if (this.#ended) return; // aborted
			this.#ended = true;
			this.#answer = answer ?? NONE;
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
			this.#answer = NONE;
			this.#to(4);
			this.#emit("abort");
			this.#emit("loadend");
			this.#state = 0;
		}

		/** Whether the vault answers, not the server */
		get #isOurs() { return this.#request && !this.#answer.response; }

		get readyState() { return this.#request ? this.#state : this.#native.readyState; }
		get status() { return this.#isOurs ? this.#answer.status : this.#native.status; }
		get statusText() { return this.#isOurs ? "" : this.#native.statusText; }
		get responseURL() {
			if (!this.#isOurs) return this.#native.responseURL;
			return this.#answer.status ? this.#request.url : "";
		}
		get responseText() { return this.#isOurs ? textOf(this.#answer.body) : this.#native.responseText; }
		get response() {
			if (!this.#isOurs) return this.#native.response;
			if (!this.#answer.status) return this.responseType === "" || this.responseType === "text" ? "" : null;
			return RESPONSES[this.responseType](this.#answer.body, this.getResponseHeader("content-type") ?? "");
		}
		get responseXML() {
			if (!this.#isOurs) return this.#native.responseXML;
			const isXml = /xml/i.test(this.getResponseHeader("content-type") ?? "");
			return isXml ? new DOMParser().parseFromString(this.responseText, "application/xml") : null;
		}
		getResponseHeader(name) {
			return this.#isOurs ? new Headers(this.#answer.headers).get(name) : this.#native.getResponseHeader(name);
		}
		getAllResponseHeaders() {
			if (!this.#isOurs) return this.#native.getAllResponseHeaders();
			return [...new Headers(this.#answer.headers)].map(([name, value]) => `${name}: ${value}\r\n`).join("");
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

	return VaultXMLHttpRequest;
});
