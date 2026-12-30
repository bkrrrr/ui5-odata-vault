// Recording the OData data an app reads in the app's frame (same origin), with no Playwright: every
// document the frame loads gets its XMLHttpRequest and fetch wrapped as early as it can be (before
// UI5 starts its models), and what goes over them goes to the DataCollector.
//
//   const data = watchFrameData(frame);
//   ...                                   // the user works in the app
//   const { services } = await data.finish();  // rows per entity set, as before the recording

import { DataCollector } from "./collect.js";

const MARK = "__ui5gData";
const TEXT = /json|xml|multipart|text/i;
const MANIFEST = /\/manifest\.json(?:[?#]|$)/;

const textOrNull = (body) => (typeof body === "string" ? body : null);

function answerOf(xhr) {
	if (xhr.status === 204) return "";
	if (xhr.responseType === "json") return JSON.stringify(xhr.response);
	return xhr.responseType === "" || xhr.responseType === "text" ? xhr.responseText : null;
}

function wrapXhr(win, take) {
	const proto = win.XMLHttpRequest.prototype;
	const { open, send, setRequestHeader } = proto;
	const report = (xhr) => {
		const type = xhr.getResponseHeader("content-type") ?? "";
		if (!xhr.status || (!TEXT.test(type) && xhr.status !== 204)) return;
		take({ ...xhr[MARK], status: xhr.status, responseType: type, response: answerOf(xhr) });
	};
	proto.open = function (method, url, ...rest) {
		const { href } = new URL(url, win.location.href);
		this[MARK] = { method: String(method).toUpperCase(), url: href, requestType: null };
		return open.call(this, method, url, ...rest);
	};
	proto.setRequestHeader = function (name, value) {
		if (this[MARK] && /^content-type$/i.test(name)) this[MARK].requestType = value;
		return setRequestHeader.call(this, name, value);
	};
	proto.send = function (body) {
		if (this[MARK]) {
			this[MARK].body = textOrNull(body);
			this.addEventListener("loadend", () => report(this));
		}
		return send.call(this, body);
	};
}

/** @param {Set<Promise<void>>} reading  answers whose copy is still being read */
function wrapFetch(win, take, reading) {
	if (!win.fetch) return;
	const original = win.fetch.bind(win);
	win.fetch = async (input, init = {}) => {
		const answer = await original(input, init), type = answer.headers.get("content-type") ?? "";
		if (!TEXT.test(type) && answer.status !== 204) return answer;
		const request = {
			method: String(init.method ?? input.method ?? "GET").toUpperCase(),
			url: new URL(input.url ?? String(input), win.location.href).href,
			requestType: new win.Headers(init.headers ?? input.headers).get("content-type"), body: textOrNull(init.body)
		};
		const copy = answer.clone().text()
			.then((response) => take({ ...request, status: answer.status, responseType: type, response }))
			.catch(() => {}).finally(() => reading.delete(copy));
		reading.add(copy);
		return answer;
	};
}

/** The frame's window if it is not wrapped yet */
function newWindow(frame) {
	try {
		const win = frame.contentWindow;
		if (!win?.XMLHttpRequest || win[MARK]) return null;
		win[MARK] = true;
		return win;
	} catch {
		return null; // another origin: nothing to see
	}
}

/** @param {HTMLIFrameElement} frame */
export function watchFrameData(frame) {
	const collector = new DataCollector(), reading = new Set();
	let active = true;
	const take = (exchange) => {
		if (!active) return;
		try {
			if (!MANIFEST.test(exchange.url)) collector.exchange(exchange);
			else if (exchange.status === 200) collector.manifest(exchange.url, JSON.parse(exchange.response));
		} catch { /* not JSON after all, or a frame that went away */ }
	};
	const hook = () => {
		const win = newWindow(frame);
		if (!win) return;
		wrapXhr(win, take);
		wrapFetch(win, take, reading);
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
	const fetchMetadata = async (root) => {
		const url = `${root}$metadata`, answer = await fetch(url).catch(() => null);
		if (answer?.ok) collector.exchange({ method: "GET", url, status: 200, response: await answer.text() });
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
			await Promise.all(collector.missingMetadata().map(fetchMetadata));
			return collector.result();
		}
	};
}
