# ui5-odata-vault

Two things for UI5 apps with OData:

- **Offline data:** keep chosen OData data (V4 and V2) on the device. While the server cannot be reached, the app reads, filters,
  sorts and changes it as before; the changes are sent later. It does not matter where the app
  runs: in a browser, installed from it (PWA), or packaged, for example with Capacitor.
- **Recording:** the data an app reads becomes files for a mock server.

Early version.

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
	Vault.start({ component: "my.app" }).finally(() => {
		sap.ui.require(["sap/ui/core/ComponentSupport"]);   // the app, as before
	});
});
```

| Option | |
|---|---|
| `component` | your component's name: all OData data sources of its `manifest.json` are used, one or many, V4 and V2 |
| `services` | or their addresses: `["https://my.server/odata/v4/orders/"]` |
| `mode` | `"auto"` (default): the stored data only while the server cannot be reached. `"local"`: always, for what is stored; changes wait for a sync |
| `headers` | a function that returns headers for the vault's own requests, for example an `Authorization` |
| `name` | the database's name, if several apps share an origin |
| `store` | another place for the data, see [Where the data is](#where-the-data-is) |

### Fetch, update, reset

```js
const vault = await Vault.ready();
await vault.fetch("Orders", { filter: "status eq 'O'", expand: "items,customer" });
await vault.update();   // everything again that was fetched
await vault.reset();    // removes it; fails while changes are unsent, unless { force: true }
```

`filter` and `expand` are written as the service wants them: `substringof('desk',title)` for V2.

Fetching a set again replaces what was fetched before. With a `name`, several selections of one set are kept.

If several services have a set of that name, say which: `{ service: "/odata/v4/stock/" }`.

Expand what your app shows together with the rows: what was never fetched cannot be shown offline. The app then gets
an error that names it, not an empty list.

### Change and sync

While the server cannot be reached, creating, changing and deleting works on the stored data and is put on a list.
`sync()` sends the list, for all services, then loads everything again:

```js
const { sent, open } = await vault.sync();
```

- **While changes wait**, the app sees the stored data with them, also when it is online again.
- **Conflicts:** if someone else changed or deleted the record, your change is not sent. It waits for a decision:
  `vault.resolve(id, "mine")` or `vault.resolve(id, "server")`. Everything else is sent. This needs ETags; without
  them the server cannot tell, and the last change wins.
- **Refused changes** stay on the list with the server's message. Correct the record, or drop the change.
- **New records** with a GUID key keep the key made on the device. Other keys are made up (large negative numbers, or
  `$new-…`) until the server gives the real one, which then replaces it everywhere.
- **If the connection breaks** while a change is being sent, the next sync asks the server whether it arrived. If
  nobody can tell, the change is marked "unclear" and never sent again unasked.
- A `$batch` change set stays together: all of it is done or none.

After a sync, refresh your models (`model.refresh()`), for example in the button's `done` event.

### Controls

Optional, plain `sap.m` buttons and texts:

```xml
<OverflowToolbar xmlns:v="ui5.odata.vault">
	<v:Status/>
	<v:FetchButton entitySet="Orders" expand="items,customer" done=".onRefresh"/>
	<v:FetchButton text="Fetch with Filter" entitySet="Orders" filterDialog="true" filterFields="title,status,dueOn"/>
	<v:UpdateButton/>
	<v:ChangesButton/>
	<v:SyncButton done=".onRefresh"/>
	<v:ResetButton/>
</OverflowToolbar>
```

**Sync** covers all services. If a change needs a decision, it opens the list of changes, which **Changes** also shows.

For your own, `Vault.getModel()` is a JSON model with `online`, `busy`, `lastFetch` (how old the oldest data is),
`sets` (`set`, `filter`, `rows`, `fetchedAt`), `pending` and `conflicts` (numbers) and `changes` (`id`, `set`, `title`,
`kind`, `state`, `message`, `fields`).

### What works offline

- `$filter` (comparisons, `and`, `or`, `not`, `in`, `any`, `all`, text and date functions, fields of other sets),
  `$orderby`, `$top`, `$skip`, `$count`, `$select`, `$expand`, `$search` (words and phrases), `$batch`
- `POST`, `PATCH` (V2: `MERGE`), `DELETE`, new records with their items (deep create)
- Anything else, for example `$apply`, functions and actions, gets an error that names it, never a wrong result
- Text is sorted by character code, as most databases do. A server with a language's own order sorts differently

### Where the data is

In a store, a small object with `all`, `write` and `close` (see [memory.js](src/vault/store/memory.js)):

| Store | |
|---|---|
| `indexedDbStore(name)` | The default, works everywhere. Several windows of the app can be open. The vault asks the browser to keep the data; it decides itself, so it may still delete it when storage runs low |
| `sqliteStore(name)` | For an app packaged with Capacitor. Used by itself if [@capacitor-community/sqlite](https://github.com/capacitor-community/sqlite) is there. The system does not clean it up. Not yet tried on a device |
| your own | `Vault.start({ store })` |

If the data is deleted, what was fetched can be fetched again; **changes that are not sent yet are lost**. Sync often.

**The data is stored unencrypted.** Fetch only what may lie on the device, and call `reset()` when a user signs out.
The SQLite plugin can encrypt: give it a secret, then `store: sqliteStore("my-app", { encrypted: true })`, from
`ui5/odata/vault/core`.

### Good to know

- Not possible offline: file uploads, `PUT`, links to other records (`@odata.bind`, `$links`), and Fiori elements' drafts.
- All stored rows are held in memory. Thousands are fine; do not fetch a whole system.
- The vault keeps data, not the app. To start without a server, the app's own files must be on the device: packaged
  with it, or kept by a service worker.
- Changes are sent only by a sync, while the app is open.
- If the app comes from another origin than its data, as packaged apps do, the server must allow it (CORS), or the
  requests go through native HTTP (Capacitor's `CapacitorHttp`).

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
