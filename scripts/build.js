// The vault (src/vault, ES modules) as one UI5 module, ui5/odata/vault/core.js: `npm run build`.
import { build } from "esbuild";

await build({
	entryPoints: ["src/vault/index.js"],
	outfile: "ui5/src/ui5/odata/vault/core.js",
	bundle: true,
	format: "iife",
	globalName: "vault",
	target: "es2022",
	banner: { js: "// Built from src/vault by scripts/build.js\nsap.ui.define([], function() {\n\"use strict\";" },
	footer: { js: "return vault;\n});" }
});
