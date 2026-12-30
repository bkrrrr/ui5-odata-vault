import js from "@eslint/js";
import globals from "globals";

const LINES = { skipBlankLines: true, skipComments: true };

export default [
	{ ignores: ["node_modules/", ".features-gen/", "types/", "playwright-report/", "test-results/", "ui5/src/ui5/odata/vault/core.js"] },
	js.configs.recommended,
	{
		files: ["**/*.js"],
		languageOptions: { ecmaVersion: 2024, sourceType: "module", globals: globals.node },
		linterOptions: { reportUnusedDisableDirectives: "error" },
		rules: {
			"max-len": ["error", { code: 120, tabWidth: 4, ignoreStrings: true, ignoreTemplateLiterals: true,
				ignoreRegExpLiterals: true, ignoreUrls: true, ignoreComments: false }],
			complexity: ["error", 10],
			"max-depth": ["error", 3],
			"max-lines": ["error", { max: 400, ...LINES }],
			"max-lines-per-function": ["error", { max: 50, ...LINES }],
			"max-params": ["error", 4],
			eqeqeq: ["error", "always", { null: "ignore" }],
			"no-else-return": "error",
			"no-nested-ternary": "error",
			"no-param-reassign": "error",
			"no-shadow": "error",
			"no-var": "error",
			"object-shorthand": "error",
			"prefer-const": "error"
		}
	},
	{
		// runs in the page
		files: ["src/vault/**/*.js"],
		languageOptions: { globals: globals.browser }
	},
	{
		// one function around the module, with its dependencies as parameters
		files: ["ui5/**/*.js", "test/app/app/**/*.js"],
		languageOptions: { sourceType: "script", globals: { ...globals.browser, sap: "readonly" } },
		rules: { "max-lines-per-function": "off", "max-params": "off" }
	},
	{
		// functions passed to page.evaluate() run in the page
		files: ["test/unit/**/*.js"],
		languageOptions: { globals: { ...globals.node, document: "readonly", window: "readonly", XMLHttpRequest: "readonly" } }
	}
];
