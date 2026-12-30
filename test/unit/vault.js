// A vault in Node, against the test app's service: its "window" has a fetch and a network to switch off.
import { Vault, memoryStore } from "../../src/vault/index.js";
import { modelsFor, xhrFor } from "./ui5.js";

export const ROOT = "/odata/v4/orders/";
export const ROOT_V2 = "/odata/v2/orders/";
const ACCEPT = { Accept: "application/json;odata.metadata=minimal;IEEE754Compatible=true" };

/**
 * @param {{ baseURL: string, prepare?: (scope: any) => void } &
 *   Partial<ConstructorParameters<typeof Vault>[0]>} options
 */
export async function openVault({ baseURL, prepare = () => {}, ...options }) {
	const scope = {
		document: { baseURI: baseURL },
		navigator: { onLine: true },
		sent: [],
		network: fetch, // to be replaced by one that breaks
		fetch: (input, init) => {
			if (!scope.navigator.onLine) return Promise.reject(new TypeError("offline"));
			scope.sent.push(typeof input === "string" ? input : input.url);
			return scope.network(input, init);
		}
	};
	prepare(scope);
	scope.XMLHttpRequest ??= xhrFor(scope);
	const vault = await Vault.start({ services: [ROOT], store: memoryStore(), scope, models: await modelsFor(scope),
		automatic: false, ...options });
	/** The app's own request, as the model sends it */
	const send = async (method, path, body, headers) => {
		const full = /^(?:\/|http)/.test(path) ? path : `${ROOT}${path}`;
		const response = await scope.fetch(new URL(full, baseURL).href, {
			method, headers: { ...ACCEPT, ...body && { "Content-Type": "application/json" }, ...headers },
			body: body && JSON.stringify(body)
		});
		const text = await response.text();
		const isJson = /json/.test(response.headers.get("content-type") ?? "");
		return { status: response.status, body: isJson ? JSON.parse(text) : text };
	};
	return { vault, scope, send, get: (path) => send("GET", path) };
}
