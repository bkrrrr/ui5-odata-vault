// UI5's models in Node, in a window of jsdom. Their requests go through the "window" of the vault they belong to.
import { JSDOM } from "jsdom";
import { pathToFileURL } from "node:url";
import { resources } from "@abnamo/openui5";
import { load } from "./core.js";

const { OWN_HEADER } = load("core/http");

const library = new URL("../../ui5/src/ui5/odata/vault", import.meta.url).href;
/** The vaults' windows by the vault's id */
const scopes = new Map();

globalThis.ProgressEvent ??= class extends Event {};

/** The XMLHttpRequest of a window that only has a fetch */
export const xhrFor = (scope, send = scope.fetch) => class extends EventTarget {
	#request;
	#headers = {};
	#response = new Headers();
	readyState = 0;
	status = 0;
	statusText = "";
	responseText = "";
	responseType = "";
	upload = new EventTarget();
	get response() { return this.responseText; }
	open(method, url) {
		this.#request = { method, url: new URL(url, scope.document.baseURI).href };
		this.readyState = 1;
	}
	setRequestHeader(name, value) { this.#headers[name] = value; }
	async send(body) {
		const { method, url } = this.#request;
		try {
			const answer = await send(url, { method, headers: this.#headers, body: body ?? undefined });
			this.responseText = await answer.text();
			this.status = answer.status;
			this.#response = answer.headers;
		} catch { /* no connection: the status stays 0 */ }
		this.readyState = 4;
		for (const type of ["readystatechange", this.status ? "load" : "error", "loadend"]) {
			const event = new Event(type);
			this[`on${type}`]?.(event);
			this.dispatchEvent(event);
		}
	}
	getResponseHeader(name) { return this.#response.get(name); }
	getAllResponseHeaders() { return [...this.#response].map(([name, value]) => `${name}: ${value}\r\n`).join(""); }
	abort() {}
	overrideMimeType() {}
};

/** Knows only when it is sent whose request it is */
function forwarding(Own) {
	return function XMLHttpRequest() {
		const calls = [], handlers = {}, headers = {};
		let real = null;
		const record = {
			open: (...args) => calls.push(["open", args]),
			setRequestHeader: (name, value) => {
				headers[name.toLowerCase()] = value;
				calls.push(["setRequestHeader", [name, value]]);
			},
			addEventListener: (...args) => calls.push(["addEventListener", args]),
			abort: () => {},
			send(body) {
				const scope = scopes.get(headers[OWN_HEADER]);
				real = scope ? new scope.XMLHttpRequest() : new Own();
				Object.assign(real, handlers);
				for (const [name, args] of calls) real[name](...args);
				real.send(body);
			}
		};
		return new Proxy(this, {
			get: (target, name) => {
				if (!real) return record[name] ?? handlers[name] ?? (name === "readyState" ? calls.length && 1 : target[name]);
				return typeof real[name] === "function" ? real[name].bind(real) : real[name];
			},
			set: (_, name, value) => {
				(real ?? handlers)[name] = value;
				return true;
			}
		});
	};
}

let starting = null, delay = 0;
/** As in a busy page or a tab in the background: UI5's timers come late @param {number} ms */
export const slowTimers = (ms) => {
	delay = ms;
};
async function start() {
	const src = new URL("sap-ui-core.js", `${pathToFileURL(resources).href}/`).href;
	const { window } = new JSDOM(`<script id="sap-ui-bootstrap" src="${src}" data-sap-ui-async="true" data-sap-ui-log-level="FATAL"
		data-sap-ui-compat-version="edge" data-sap-ui-resource-roots='{ "ui5.odata.vault": "${library}" }'></script>`,
	{ url: src, runScripts: "dangerously", resources: "usable" });
	await new Promise((resolve) => { window.addEventListener("load", resolve); });
	const { setTimeout: later } = window;
	window.setTimeout = (callback, ms = 0, ...args) => later.call(window, callback, ms + delay, ...args);
	window.XMLHttpRequest = forwarding(window.XMLHttpRequest);
	return new Promise((resolve, reject) => { window.sap.ui.require(["ui5/odata/vault/models"], resolve, reject); });
}

/** The library's module with UI5's models, for one vault */
export async function modelsFor(scope) {
	const models = await (starting ??= start());
	const inScope = (method) => (options) => {
		scopes.set(options.headers[OWN_HEADER], scope);
		return models[method](options);
	};
	return { ...models, requestMetadata: inScope("requestMetadata"), connect: inScope("connect") };
}
