// All tests, and which code they run: npm run coverage
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { reportOf } from "./report.js";

/** Percent that must be run by a test */
const LINES = 98;
const counts = fileURLToPath(new URL("../../.coverage/", import.meta.url));

rmSync(counts, { recursive: true, force: true });
const { status } = spawnSync("playwright", ["test", ...process.argv.slice(2)], {
	stdio: "inherit", env: { ...process.env, NODE_V8_COVERAGE: counts }
});
const report = reportOf();
await report.addFromDir(counts);
const { summary: { lines } } = await report.generate();
const isEnough = process.argv.length > 2 || lines.pct >= LINES; // only a part of the tests: no judgement
if (!isEnough) console.error(`Only ${lines.pct} % of the lines are run by a test, at least ${LINES} % should be`);
process.exitCode = isEnough ? status ?? 1 : 1;
