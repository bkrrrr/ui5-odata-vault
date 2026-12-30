import js from "@eslint/js";
import globals from "globals";

const LENGTH = { code: 120, tabWidth: 4, ignoreStrings: true, ignoreTemplateLiterals: true,
	ignoreRegExpLiterals: true, ignoreUrls: true, ignoreComments: false };
const LINES = { skipBlankLines: true, skipComments: true };

export default [
	{ ignores: ["node_modules/", ".features-gen/", "types/", "playwright-report/", "test-results/", "dist/", "test/app/app/dist/"] },
	js.configs.recommended,
	{
		files: ["**/*.js"],
		languageOptions: { ecmaVersion: 2024, sourceType: "module", globals: globals.node },
		linterOptions: { reportUnusedDisableDirectives: "error" },
		rules: {
			"max-len": ["error", LENGTH],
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
		// one function around the module, with its dependencies as parameters
		files: ["ui5/**/*.js", "test/app/app/**/*.js"],
		languageOptions: { sourceType: "script", globals: { ...globals.browser, sap: "readonly" } },
		rules: {
			// that function is as long as the file: its inner ones are limited by their statements and parameters
			"max-len": ["error", { ...LENGTH, code: 124 }],
			"max-lines-per-function": "off",
			"max-statements": ["error", 25, { ignoreTopLevelFunctions: true }],
			"max-params": "off",
			"no-restricted-syntax": ["error", {
				selector: ":not(Program > ExpressionStatement > CallExpression) > :function[params.length>4]",
				message: "Too many parameters: at most 4"
			}]
		}
	},
	{
		// functions passed to page.evaluate() run in the page
		files: ["test/unit/**/*.js"],
		languageOptions: { globals: { ...globals.node, document: "readonly", window: "readonly", XMLHttpRequest: "readonly" } }
	}
];
