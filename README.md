# ui5-odata-vault

Two things for UI5 apps with OData:

- **Offline data:** keep chosen OData V4 data on the device. While the server cannot be reached, the app reads, filters
  and sorts it as before. Made for apps packaged with [Capacitor](https://capacitorjs.com), works in a browser too.
- **Recording:** the data an app reads becomes files for a mock server.

Early version. Offline data is read-only for now; writing and syncing, and OData V2, come next.

## Offline data

Your views, bindings and controllers stay as they are. The vault sits between the UI5 model and the network and
answers the model's requests from the stored rows when the server does not.

### Set up

```sh
npm install ui5-odata-vault
```

UI5 Tooling finds the library `ui5.odata.vault` in it. Add it to your `manifest.json` under
`sap.ui5/dependencies/libs`, and start the vault before your component, in an init module:

```html
<script id="sap-ui-bootstrap" ... data-sap-ui-on-init="module:my/app/init"></script>
```

```js
// init.js
sap.ui.define(["ui5/odata/vault/Vault"], (Vault) => {
	"use strict";
	Vault.start({ services: ["/odata/v4/orders/"] });   // as in the manifest; absolute in a packaged app
	sap.ui.require(["sap/ui/core/ComponentSupport"]);
});
```

| Option | |
|---|---|
| `services` | the V4 services' addresses |
| `mode` | `"auto"` (default): the stored data only while the server cannot be reached. `"local"`: always, for what is stored |
| `headers` | a function that returns headers for the vault's own requests, for example an `Authorization` |
| `name` | the database's name, if several apps share an origin |
| `store` | your own store: `{ all, write, close }`, see [memory.js](src/vault/store/memory.js) |

### Fetch, update, reset

```js
const vault = await Vault.ready();
await vault.fetch("Orders", { filter: "status eq 'O'", expand: "items,customer" });
await vault.update();   // everything again that was fetched
await vault.reset();    // removes it
```

Fetching a set again replaces what was fetched before. With a `name`, several selections of one set are kept.

Expand what your app shows together with the rows: what was never fetched cannot be shown offline. The app then gets
an error that names it, not an empty list.

### Controls

Optional, plain `sap.m` buttons and texts:

```xml
<OverflowToolbar xmlns:v="ui5.odata.vault">
	<v:Status/>
	<v:FetchButton entitySet="Orders" expand="items,customer" done=".onRefresh"/>
	<v:FetchButton text="Fetch with Filter" entitySet="Orders" filterDialog="true" filterFields="title,status,dueOn"/>
	<v:UpdateButton/>
	<v:ResetButton/>
</OverflowToolbar>
```

For your own, `Vault.getModel()` is a JSON model with `online`, `busy`, `lastFetch` (how old the oldest data is) and
`sets` (`set`, `filter`, `rows`, `fetchedAt`).

### What works offline

- `$filter` (comparisons, `and`, `or`, `not`, `in`, `any`, `all`, text and date functions, fields of other sets),
  `$orderby`, `$top`, `$skip`, `$count`, `$select`, `$expand`, `$search` (words and phrases), `$batch`
- Anything else, for example `$apply`, functions and actions, gets an error that names it, never a wrong result
- Text is sorted by character code, as most databases do. A server with a language's own order sorts differently

### Good to know

- **The data is stored unencrypted.** Fetch only what may lie on the device, and call `reset()` when a user signs out.
- It is kept in IndexedDB, which iOS may delete when the device runs low on storage.
- All stored rows are held in memory. Thousands are fine; do not fetch a whole system.
- The app's own files must be on the device: Capacitor does that, a plain web page does not.
- Requests of a packaged app go to another origin: allow it on the server (CORS), or turn on Capacitor's `CapacitorHttp`.

## Recording

Records the OData data an app reads (V2 and V4, `$batch` included), as files for SAP's
[UI5 tooling mock server](https://www.npmjs.com/package/@sap-ux/ui5-middleware-fe-mockserver).

### With Playwright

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

### In the browser

An app in a frame of the same origin, without Playwright:

```js
import { watchFrameData } from "ui5-odata-vault/record";

const data = watchFrameData(frame);        // before the app loads
const { services } = await data.finish();
```

The frame's `XMLHttpRequest` and `fetch` are wrapped as soon as the app's page exists.

### What is recorded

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
