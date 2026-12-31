import { defineConfig, devices } from "@playwright/test";
import { defineUi5BddConfig } from "ui5-playwright-gherkin";

// the tests that write use a server one after the other: each of these groups has its own
const PORTS = { reading: 8766, writing: 8767, drafts: 8768, features: 8769, "draft features": 8770 };
const baseURL = (group) => `http://localhost:${PORTS[group]}`;
const server = (group) => ({
	command: "node test/app/server.js", url: `${baseURL(group)}/odata/v4/orders/Notes`,
	reuseExistingServer: false, env: { PORT: String(PORTS[group]) }
});
const CI = !!process.env.CI;
// what a person does in the app: written with the step library
const features = defineUi5BddConfig({ features: "test/features/*.feature", steps: "test/steps/*.js" });

const DRAFTS = ["writing/*drafts.spec.js", "writing/uploads.spec.js"], DRAFT_FEATURES = "**/{drafts,v2}.feature.spec.js";
const APP = {
	ui5AnimationMode: "none", locale: "en-US",
	ui5Sites: {
		"Orders": "/app/index.html", "Offline Data": "/app/index.html#/offline",
		"Nothing": "/app/index.html#/nothing/here", "Offline Data (V2)": "/app/v2.html#/offline",
		"Draft Orders": "/app/draft.html", "Offline Data (Drafts)": "/app/draft.html#/offline"
	}
};
const serial = (group, use = {}) => ({ use: { baseURL: baseURL(group), ...use }, fullyParallel: false, workers: 1 });

export default defineConfig({
	testDir: "test/unit",
	build: { external: ["**/src/record/**"] }, // as it is written: Node and the browser count the same lines
	fullyParallel: true,
	forbidOnly: CI,
	retries: 0,
	reporter: CI ? [["github"], ["list"]] : [["list"], ["json", { outputFile: "test-results/results.json" }]],
	use: { trace: "retain-on-failure", ...devices["Desktop Chrome"] },
	projects: [
		{ name: "reading", testIgnore: "writing/**", use: { baseURL: baseURL("reading") } },
		{ name: "writing", testMatch: "writing/**", testIgnore: DRAFTS, ...serial("writing") },
		{ name: "drafts", testMatch: DRAFTS, ...serial("drafts") },
		{ name: "features", testDir: features, testIgnore: DRAFT_FEATURES, ...serial("features", APP) },
		{ name: "draft features", testDir: features, testMatch: DRAFT_FEATURES, ...serial("draft features", APP) }
	],
	webServer: Object.keys(PORTS).map(server)
});
