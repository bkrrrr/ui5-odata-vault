import js from "@eslint/js";
import globals from "globals";

export default [
	{ ignores: ["node_modules/", ".features-gen/", "types/", "playwright-report/", "test-results/", "ui5/src/ui5/odata/vault/core.js"] },
	js.configs.recommended,
	{
		files: ["**/*.js"],
		languageOptions: { ecmaVersion: 2024, sourceType: "module", globals: globals.node },
		rules: {
			"max-len": ["error", { code: 120, tabWidth: 4, ignoreStrings: true, ignoreTemplateLiterals: true,
				ignoreRegExpLiterals: true, ignoreUrls: true, ignoreComments: false }]
		}
	},
	{
		// runs in the page
		files: ["src/vault/**/*.js"],
		languageOptions: { globals: globals.browser }
	},
	{
		files: ["ui5/**/*.js", "test/app/app/**/*.js"],
		languageOptions: { sourceType: "script", globals: { ...globals.browser, sap: "readonly" } }
	},
	{
		// functions passed to page.evaluate() run in the page
		files: ["test/unit/**/*.js"],
		languageOptions: { globals: { ...globals.node, document: "readonly", window: "readonly", XMLHttpRequest: "readonly" } }
	}
];
