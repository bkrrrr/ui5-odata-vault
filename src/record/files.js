// Recorded OData data as the files of SAP's UI5 tooling mock server (@sap-ux/ui5-middleware-fe-mockserver):
// the service's metadata.xml, and one <EntitySet>.json (an array of rows) per entity set in its
// mockdataPath. Existing files are merged, and the latest recording wins: recorded values replace the
// ones there and missing fields are added; rows and fields the recording did not see stay.
// No file system here: the caller reads the existing files and writes the result (Node, a Git host).

import { actionsFile } from "./actionsFile.js";
import { parseMetadata } from "./metadata.js";

/**
 * @typedef {object} MockFileChanges
 * @property {Record<string, string>} files  path → new content (only files that change)
 * @property {Record<string, { added: number, updated: number, total: number }>} sets  per entity set:
 *   rows added, rows that were there and got other values or more fields, rows in the file afterwards
 * @property {boolean} metadataDiffers  the service's $metadata was not the metadata.xml there (which is replaced)
 * @property {string[]} kept  action files that exist already: never overwritten (they may be hand-written)
 */

const keyOf = (keys, row) => JSON.stringify(keys.map((k) => row[k]));
const text = (rows) => `${JSON.stringify(rows, null, 4)}\n`;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const join = (...parts) => parts.filter(Boolean).join("/").replace(/\/{2,}/g, "/");
const folderOf = (path) => path.split("/").slice(0, -1).join("/");

function rowsIn(content) {
	try {
		const rows = JSON.parse(content ?? "[]");
		return Array.isArray(rows) ? rows : [];
	} catch {
		return [];
	}
}

/** The files that are missing or have other content, spaces around it aside */
const changedOf = (files, read) => Object.fromEntries(Object.entries(files)
	.filter(([path, content]) => read(path)?.trim() !== content.trim()));

function documentsOf({ metadata, annotations = {} }, metadataPath) {
	const documents = Object.entries(annotations)
		.map(([name, content]) => [join(folderOf(metadataPath), `${name}.xml`), content]);
	return Object.fromEntries([...metadata ? [[metadataPath, metadata]] : [], ...documents]);
}

/** Recorded rows over those of a file @param {(key: string) => Set<string> | undefined} unsureOf */
function mergeRows(existing, recorded, keys, unsureOf) {
	const rows = new Map(existing.map((row) => [keyOf(keys, row), row]));
	let added = 0, updated = 0;
	for (const row of recorded) {
		const key = keyOf(keys, row), old = rows.get(key), unsure = unsureOf(key);
		const sure = Object.entries(row).filter(([field]) => !old || !unsure?.has(field) || !(field in old));
		const next = { ...old, ...Object.fromEntries(sure) };
		if (!old) added++;
		else if (!same(next, old)) updated++;
		rows.set(key, next);
	}
	return { rows: [...rows.values()], added, updated };
}

/** The entity sets' files that change, and what is new in them */
function rowFiles({ metadata, afterChange = [], sets: recorded }, dataPath, read) {
	const meta = metadata && parseMetadata(metadata), files = {}, sets = {};
	// fields first read after the recording changed the entity: never over a value that is there
	const late = new Map(afterChange.map(({ set, key, fields }) => [`${set} ${key}`, new Set(fields)]));
	for (const [set, list] of Object.entries(recorded)) {
		const path = join(dataPath, `${set}.json`), keys = meta?.sets[set]?.keys ?? [], old = read(path);
		const { rows, added, updated } = mergeRows(rowsIn(old), list, keys, (key) => late.get(`${set} ${key}`));
		if (added || updated || old == null) files[path] = text(rows);
		sets[set] = { added, updated, total: rows.length };
	}
	return { files, sets };
}

/** What the actions did, for the mock server: <set>.js (bound) or EntityContainer.js */
function actionFiles(actions, dataPath, esm) {
	const useful = actions.filter(({ effects }) => Object.keys(effects).length);
	const byFile = Map.groupBy(useful, ({ bound, set }) => join(dataPath, `${bound ? set : "EntityContainer"}.js`));
	return Object.fromEntries([...byFile].map(([path, list]) => [path, actionsFile(list, esm)]));
}

/**
 * @param {import("./collect.js").RecordedService} service
 * @param {object} where
 * @param {string} where.metadataPath  e.g. "webapp/localService/mainService/metadata.xml"
 * @param {string} where.dataPath  the mockdataPath, e.g. "webapp/localService/mainService/data"
 * @param {(path: string) => string | null | undefined} [where.read]  an existing file's content
 * @param {boolean} [where.esm]  action files as ES modules (the app's package.json says "type": "module")
 * @returns {MockFileChanges}
 */
export function mockFiles(service, { metadataPath, dataPath, read = () => null, esm = false }) {
	const isThere = (path) => read(path) != null, documents = changedOf(documentsOf(service, metadataPath), read);
	const rows = rowFiles(service, dataPath, read);
	const [kept, missing] = [true, false].map((there) => (
		Object.entries(actionFiles(service.actions ?? [], dataPath, esm)).filter(([path]) => isThere(path) === there)));
	return {
		files: { ...documents, ...rows.files, ...Object.fromEntries(missing) }, sets: rows.sets,
		metadataDiffers: metadataPath in documents && isThere(metadataPath), kept: kept.map(([path]) => path)
	};
}

/**
 * Where a service's files go by the UI5 tooling defaults, inside the app's webapp folder:
 * the manifest's localUri (its folder), else localService/<dataSource>/; data in "data" beside it.
 * @param {{ dataSource: string | null, localUri: string | null, url: string }} service
 * @param {string} [webapp]  the app's webapp folder, relative to the repo ("webapp")
 */
export function defaultMockPaths(service, webapp = "webapp") {
	const name = service.dataSource ?? service.url.split("/").filter(Boolean).at(-1) ?? "service";
	const metadataPath = service.localUri && !/^\w+:|^\//.test(service.localUri)
		? join(webapp, service.localUri.replace(/^\.\//, ""))
		: join(webapp, "localService", name, "metadata.xml");
	const folder = folderOf(metadataPath);
	return { metadataPath, dataPath: join(folder, "data") };
}
