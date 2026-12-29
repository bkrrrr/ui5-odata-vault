// Recording the OData data an app reads in the app's frame (same origin), with no Playwright: every
// document the frame loads gets its XMLHttpRequest and fetch wrapped as early as it can be (before
// UI5 starts its models), and what goes over them goes to the DataCollector:
// manifests name the services, then $metadata, $batch and every other exchange.
//
//   const data = watchFrameData(frame);
//   ...                                   // the user works in the app
//   const { services } = await data.finish();  // rows per entity set, as before the recording

import { DataCollector } from "./collect.js";

const MARK = "__ui5gData";
const TEXT = /json|xml|multipart|text/i;

/** @param {HTMLIFrameElement} frame */
export function watchFrameData(frame) {
	const collector = new DataCollector();
	let active = true;
	const reading = new Set(); // answers to fetch whose copy is still being read
	const take = (exchange) => {
		if (!active) return;
		try {
			if (/\/manifest\.json(?:[?#]|$)/.test(exchange.url)) {
				if (exchange.status === 200 && exchange.response) {
					collector.manifest(exchange.url, JSON.parse(exchange.response));
				}
				return;
			}
			collector.exchange(exchange);
		} catch { /* not JSON after all, or a frame that went away */ }
	};

	const hook = () => {
		let win;
		try {
			win = frame.contentWindow;
			if (!win || win[MARK] || !win.XMLHttpRequest) return;
			win[MARK] = true;
		} catch {
			return; // another origin: nothing to see
		}
		const proto = win.XMLHttpRequest.prototype;
		const { open, send, setRequestHeader } = proto;
		proto.open = function (method, url, ...rest) {
			const href = new URL(url, win.location.href).href;
			this[MARK] = { method: String(method).toUpperCase(), url: href, requestType: null };
			return open.call(this, method, url, ...rest);
		};
		proto.setRequestHeader = function (name, value) {
			if (this[MARK] && /^content-type$/i.test(name)) this[MARK].requestType = value;
			return setRequestHeader.call(this, name, value);
		};
		proto.send = function (body) {
			const info = this[MARK];
			if (info) {
				info.body = typeof body === "string" ? body : null;
				this.addEventListener("loadend", () => {
					const type = this.getResponseHeader("content-type") ?? "";
					if (this.status === 0 || (!TEXT.test(type) && this.status !== 204)) return;
					let response = null;
					if (this.responseType === "" || this.responseType === "text") response = this.responseText;
					else if (this.responseType === "json") response = JSON.stringify(this.response);
					take({ ...info, status: this.status, responseType: type, response: this.status === 204 ? "" : response });
				});
			}
			return send.call(this, body);
		};
		const fetch = win.fetch?.bind(win);
		if (fetch) {
			win.fetch = async (input, init = {}) => {
				const answer = await fetch(input, init);
				const url = new URL(typeof input === "string" || input instanceof win.URL ? String(input) : input.url, win.location.href).href;
				const type = answer.headers.get("content-type") ?? "";
				if (TEXT.test(type) || answer.status === 204) {
					const copy = answer.clone().text().then((response) => take({
						method: String(init.method ?? input.method ?? "GET").toUpperCase(), url, status: answer.status,
						requestType: new win.Headers(init.headers ?? input.headers).get("content-type"),
						body: typeof init.body === "string" ? init.body : null, responseType: type, response
					})).catch(() => {}).finally(() => reading.delete(copy));
					reading.add(copy);
				}
				return answer;
			};
		}
	};
	// A new document gets a new window: look for it often while it loads, so the wrap comes before UI5
	// sends its first request (UI5 loads its own files before any OData request).
	const timer = setInterval(hook, 5);
	frame.addEventListener("load", hook);
	hook();

	const stop = () => {
		active = false;
		clearInterval(timer);
		frame.removeEventListener("load", hook);
		return collector.result();
	};

	return {
		/** What was read so far. */
		result: () => collector.result(),
		/** Stops watching; what was read, per service. A service whose $metadata was missed has no rows: see finish. */
		stop,
		/**
		 * Stops watching; what was read, per service. A $metadata that was not seen (the browser had it
		 * cached, or it came before the wrap) is fetched once more, with the login of this page.
		 */
		async finish() {
			await Promise.all(reading);
			stop();
			await Promise.all(collector.missingMetadata().map(async (root) => {
				const url = `${root}$metadata`;
				const answer = await fetch(url).catch(() => null);
				if (answer?.ok) collector.exchange({ method: "GET", url, status: 200, response: await answer.text() });
			}));
			return collector.result();
		}
	};
}
