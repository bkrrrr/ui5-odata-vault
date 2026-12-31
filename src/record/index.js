// The OData recorder: what an app reads (V2 and V4, $batch included) becomes rows per entity set,
// and files for SAP's UI5 tooling mock server. Works in Node (Playwright) and in a browser.

export { DataCollector } from "./collect.js";
export { ODataRecorder } from "./ODataRecorder.js";
export { parseMetadata } from "./metadata.js";
export { pairBatch } from "./batch.js";
export { parseMultipart } from "./shared.js";
export { defaultMockPaths, mockFiles } from "./files.js";
export { watchFrameData } from "./frame.js";

/** @typedef {import("./collect.js").RecordedService} RecordedService */
