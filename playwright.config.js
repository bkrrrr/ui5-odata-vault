import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
	testDir: "test/unit",
	fullyParallel: true,
	forbidOnly: !!process.env.CI,
	retries: 0,
	reporter: process.env.CI ? [["github"], ["list"]] : [["list"], ["json", { outputFile: "test-results/results.json" }]],
	use: { trace: "retain-on-failure", ...devices["Desktop Chrome"] }
});
