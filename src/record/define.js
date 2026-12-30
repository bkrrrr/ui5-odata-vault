// Lets ES modules import UI5 modules that need nothing of UI5. Imports are evaluated in their order and without a
// pause, so: this file, the UI5 modules, then `collected()`. A real sap.ui.define of the page is back afterwards.

const page = globalThis.sap, results = [];

globalThis.sap = { ui: { define: (dependencies, factory) => results.push(factory()) } };

/** What the UI5 modules returned, in the order of their imports @returns {any[]} */
export function collected() {
	if (page) globalThis.sap = page;
	else delete globalThis.sap;
	return results;
}
