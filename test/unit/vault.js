// A vault in Node, against the test app's service: its "window" has a fetch and a network to switch off.
import { Vault, memoryStore } from "../../src/vault/index.js";

export const ROOT = "/odata/v4/orders/";
const ACCEPT = { Accept: "application/json;odata.metadata=minimal;IEEE754Compatible=true" };

/** @param {{ baseURL: string } & Partial<ConstructorParameters<typeof Vault>[0]>} options */
export async function openVault({ baseURL, ...options }) {
	const scope = {
		document: { baseURI: baseURL },
		navigator: { onLine: true },
		sent: [],
		XMLHttpRequest: class {},
		fetch: (input, init) => {
			if (!scope.navigator.onLine) return Promise.reject(new TypeError("offline"));
			scope.sent.push(typeof input === "string" ? input : input.url);
			return fetch(input, init);
		}
	};
	const vault = await Vault.start({ services: [ROOT], store: memoryStore(), scope, ...options });
	/** The app's own request, as the model sends it */
	const get = async (path) => {
		const response = await scope.fetch(new URL(`${ROOT}${path}`, baseURL).href, { headers: ACCEPT });
		const text = await response.text();
		const isJson = /json/.test(response.headers.get("content-type") ?? "");
		return { status: response.status, body: isJson ? JSON.parse(text) : text };
	};
	return { vault, scope, get };
}
