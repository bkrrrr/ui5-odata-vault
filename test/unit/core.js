// The library's core in Node: its modules need sap.ui.define and nothing else of UI5.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runInThisContext } from "node:vm";

const library = new URL("../../ui5/src/ui5/odata/vault/", import.meta.url);
const modules = new Map();

function loadFrom(url) {
	if (!modules.has(url.href)) {
		const sap = { ui: { define: (names, factory) => {
			modules.set(url.href, factory(...names.map((name) => loadFrom(new URL(`${name}.js`, url)))));
		} } };
		const filename = fileURLToPath(url);
		runInThisContext(`(function (sap) { ${readFileSync(url, "utf8")}\n})`, { filename })(sap);
	}
	return modules.get(url.href);
}

/** @param {string} name  within ui5/odata/vault, like "core/http" */
export const load = (name) => loadFrom(new URL(`${name}.js`, library));

export const { Vault, memoryStore, sqlitePlugin, sqliteStore } = load("core");
