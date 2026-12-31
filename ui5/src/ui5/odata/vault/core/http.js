// The page's XMLHttpRequest and fetch, with some requests answered by us. Everything else goes to what was there
// before: the browser's own, or a packaged app's native HTTP.
sap.ui.define(["./XMLHttpRequest"], (VaultXMLHttpRequest) => {
	"use strict";

	/**
	 * @typedef {{ method: string, url: string, headers: Record<string, string>, body: any }} HttpRequest  body: text, or
	 *   a file as the app sends it
	 * @typedef {{ status: number, headers: Record<string, string>, body: any, response?: any }} HttpAnswer
	 *   body: text, or a file's bytes; response: the server's own Response or XMLHttpRequest
	 *
	 * @callback Handler  decides about one request
	 * @param {HttpRequest} request
	 * @param {() => Promise<HttpAnswer | null>} network  sends it; null when the server cannot be reached
	 * @returns {Promise<HttpAnswer | null>}  null: as if the server could not be reached
	 */

	/** @param {typeof fetch} send  the page's own @param {Context} context @returns {typeof fetch} */
	const fetchWith = (send, { absolute, handles, handle }) => async (input, init) => {
		const isRequest = typeof input === "object" && "url" in input, url = absolute(isRequest ? input.url : String(input));
		if (!handles(url)) return send(input, init);
		const request = new Request(isRequest ? input : url, init), { method } = request;
		const network = async () => {
			try {
				const response = await send(request);
				return { status: response.status, headers: {}, body: "", response };
			} catch (error) {
				if (request.signal.aborted) throw error;
				return null;
			}
		};
		const asked = { method, url, headers: Object.fromEntries(request.headers), body: await request.clone().blob() };
		const answer = await handle(asked, network);
		if (!answer) throw new TypeError("Failed to fetch");
		if (answer.response) return answer.response;
		const { status, headers, body } = answer;
		return new Response(status === 204 ? null : body, { status, headers });
	};

	/**
	 * @param {{ handles(url: string): boolean, handle: Handler }} options
	 * @returns {() => void}  puts back what was there
	 */
	function wrapHttp(options) {
		const { XMLHttpRequest: Native, fetch: nativeFetch } = window;
		const absolute = (url) => new URL(url, document.baseURI).href;
		const context = { absolute, ...options }, wrappedFetch = fetchWith(nativeFetch.bind(window), context);
		const Wrapped = class XMLHttpRequest extends VaultXMLHttpRequest {
			constructor() {
				super(new Native(), context);
			}
		};
		window.XMLHttpRequest = /** @type {any} */ (Wrapped);
		window.fetch = wrappedFetch;
		return () => {
			// someone else may have wrapped them again
			if (window.XMLHttpRequest === /** @type {any} */ (Wrapped)) window.XMLHttpRequest = Native;
			if (window.fetch === wrappedFetch) window.fetch = nativeFetch;
		};
	}

	return wrapHttp;
});
