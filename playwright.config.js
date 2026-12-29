import { defineConfig, devices } from "@playwright/test";

const PORT = 8766;
const CI = !!process.env.CI;

export default defineConfig({
	testDir: "test/unit",
	fullyParallel: true,
	forbidOnly: CI,
	retries: 0,
	reporter: CI ? [["github"], ["list"]] : [["list"], ["json", { outputFile: "test-results/results.json" }]],
	use: { baseURL: `http://localhost:${PORT}`, trace: "retain-on-failure", ...devices["Desktop Chrome"] },
	webServer: {
		command: "node test/app/server.js",
		url: `http://localhost:${PORT}/odata/v4/orders/Notes`,
		reuseExistingServer: false,
		env: { PORT: String(PORT) }
	}
});
