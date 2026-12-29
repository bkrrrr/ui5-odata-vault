import { defineConfig, devices } from "@playwright/test";

// the tests that write have a server of their own, and use it one after the other
const PORT = 8766, WRITING_PORT = 8767;
const baseURL = (port) => `http://localhost:${port}`;
const server = (port) => ({
	command: "node test/app/server.js", url: `${baseURL(port)}/odata/v4/orders/Notes`,
	reuseExistingServer: false, env: { PORT: String(port) }
});
const CI = !!process.env.CI;

export default defineConfig({
	testDir: "test/unit",
	fullyParallel: true,
	forbidOnly: CI,
	retries: 0,
	reporter: CI ? [["github"], ["list"]] : [["list"], ["json", { outputFile: "test-results/results.json" }]],
	use: { trace: "retain-on-failure", ...devices["Desktop Chrome"] },
	projects: [
		{ name: "reading", testIgnore: "writing/**", use: { baseURL: baseURL(PORT) } },
		{ name: "writing", testMatch: "writing/**", use: { baseURL: baseURL(WRITING_PORT) }, fullyParallel: false, workers: 1 }
	],
	webServer: [server(PORT), server(WRITING_PORT)]
});
