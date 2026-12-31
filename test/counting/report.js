import { fileURLToPath } from "node:url";
import { CoverageReport } from "monocart-coverage-reports";

const root = fileURLToPath(new URL("../../", import.meta.url));
const OURS = /\/(?:ui5\/src|src\/record)\/.*\.js$/;

/** What Node and the browser counted, together */
export const reportOf = () => new CoverageReport({
	name: "ui5-odata-vault",
	outputDir: `${root}test-results/coverage`,
	baseDir: root,
	clean: false,
	entryFilter: ({ url }) => url.startsWith("file:") && OURS.test(url) && !url.includes("/node_modules/"),
	sourceFilter: (path) => OURS.test(`/${path}`),
	all: { dir: [`${root}ui5/src`, `${root}src`], filter: (path) => path.endsWith(".js") },
	reports: ["v8", "console-details", "json-summary", "json"]
});
