import { defineConfig, devices } from "@playwright/test";
import { defineUi5BddConfig } from "ui5-playwright-gherkin";

// the tests that write have a server of their own, and use it one after the other
const PORT = 8766, WRITING_PORT = 8767, FEATURES_PORT = 8768;
const baseURL = (port) => `http://localhost:${port}`;
const server = (port) => ({
	command: "node test/app/server.js", url: `${baseURL(port)}/odata/v4/orders/Notes`,
	reuseExistingServer: false, env: { PORT: String(port) }
});
const CI = !!process.env.CI;
// what a person does in the app: written with the step library
const features = defineUi5BddConfig({ features: "test/features/*.feature", steps: "test/steps/*.js" });

export default defineConfig({
	testDir: "test/unit",
	build: { external: ["**/src/record/**"] }, // as it is written: Node and the browser count the same lines
	fullyParallel: true,
	forbidOnly: CI,
	retries: 0,
	reporter: CI ? [["github"], ["list"]] : [["list"], ["json", { outputFile: "test-results/results.json" }]],
	use: { trace: "retain-on-failure", ...devices["Desktop Chrome"] },
	projects: [
		{ name: "reading", testIgnore: "writing/**", use: { baseURL: baseURL(PORT) } },
		{ name: "writing", testMatch: "writing/**", use: { baseURL: baseURL(WRITING_PORT) }, fullyParallel: false, workers: 1 },
		{
			name: "features", testDir: features, fullyParallel: false, workers: 1,
			use: {
				baseURL: baseURL(FEATURES_PORT), ui5AnimationMode: "none", locale: "en-US",
				ui5Sites: {
					"Orders": "/app/index.html", "Offline Data": "/app/index.html#/offline",
					"Nothing": "/app/index.html#/nothing/here", "Offline Data (V2)": "/app/v2.html#/offline",
					"Draft Orders": "/app/draft.html", "Offline Data (Drafts)": "/app/draft.html#/offline"
				}
			}
		}
	],
	webServer: [server(PORT), server(WRITING_PORT), server(FEATURES_PORT)]
});
