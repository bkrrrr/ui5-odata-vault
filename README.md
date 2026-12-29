# ui5-odata-vault

Records the OData data a UI5 app reads (V2 and V4, `$batch` included), as files for SAP's
[UI5 tooling mock server](https://www.npmjs.com/package/@sap-ux/ui5-middleware-fe-mockserver).

In development: keeping chosen data on the device, so an app packaged with Capacitor can read, filter and
write offline and sync later.

```sh
npm install -D ui5-odata-vault
```

## Recording with Playwright

```js
import { ODataRecorder, defaultMockPaths, mockFiles } from "ui5-odata-vault/record";

const data = new ODataRecorder(page);
data.start();                              // before the app loads
await page.goto("http://localhost:8080/index.html");
// ... use the app
const { services } = await data.stop();

for (const service of services) {
	// read: the content of a file that exists already, or null
	const { files } = mockFiles(service, { ...defaultMockPaths(service), read });
	// files: path → new content; nothing is written for you
}
```

## Recording in the browser

An app in a frame of the same origin, without Playwright:

```js
import { watchFrameData } from "ui5-odata-vault/record";

const data = watchFrameData(frame);        // before the app loads
const { services } = await data.finish();
```

The frame's `XMLHttpRequest` and `fetch` are wrapped as soon as the app's page exists.

## What is recorded

- **Where it goes.** Per OData data source of the app's manifest: `metadata.xml` (the manifest's `localUri`, else
  `localService/<dataSource>/`) and `data/<EntitySet>.json`, an array of rows.
- **The state before your changes.** The first value read of a field wins. Entities created while recording are
  left out. Fields first read after an entity was changed are listed in `afterChange`.
- **Files that exist** are merged, and the latest recording wins: recorded values replace the ones there, missing
  fields are added, `metadata.xml` is replaced when it differs. Rows and fields that were not read stay. A field in
  `afterChange` only fills a gap.
- **Actions.** What an app's action changed becomes an `executeAction` in `<EntitySet>.js`. A file that exists is
  never overwritten.
- **Drafts** (V4): only active entities.
- **Filters.** Only rows the app really read are recorded. Load a list once without filters if your tests filter it.

Recorded data is whatever the system showed you: check it for personal data before you commit it.

## License

[PolyForm Noncommercial 1.0.0](LICENSE.md): free for non-commercial use.
