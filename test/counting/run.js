// All tests, and which code they run: npm run coverage
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { reportOf } from "./report.js";

const counts = fileURLToPath(new URL("../../.coverage/", import.meta.url));

rmSync(counts, { recursive: true, force: true });
const { status } = spawnSync("playwright", ["test", ...process.argv.slice(2)], {
	stdio: "inherit", env: { ...process.env, NODE_V8_COVERAGE: counts }
});
const report = reportOf();
await report.addFromDir(counts);
await report.generate();
process.exitCode = status ?? 1;
