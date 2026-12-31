# ui5-odata-vault

Offline data for UI5 apps (OData V2 and V4), and a recorder for the OData data an app reads. Early version.

- **Offline data:** chosen OData data is kept on the device. While the server cannot be reached, the app reads, filters, sorts
  and changes it; the changes are sent later. Works in a browser, as a PWA, or packaged (for example with Capacitor).
- **Recording:** the data an app reads becomes files for a mock server.

## Offline data

### Setup

```sh
npm install ui5-odata-vault
```

Add `ui5.odata.vault` to `sap.ui5/dependencies/libs` in `manifest.json`, and say what to keep, per data source and entity set:

```json
"sap.ui5": {
	"config": {
		"ui5.odata.vault": {
			"keep": {
				"mainService": {
					"Orders": { "filter": "status eq 'O'", "expand": "items,customer" },
					"Products": {}
				}
			}
		}
	}
}
```

- `filter` and `expand` use the service's syntax (`substringof('desk',title)` for V2). Expand what the app shows with the rows:
  what was not loaded cannot be shown offline.
- Two selections of one set get names: `"Drafts": { "set": "Orders", "filter": "IsActiveEntity eq false" }`.
- Files (V4 `Edm.Stream`) are kept when named: `"media": ["image"]`, or `["items/photo"]` for expanded rows.

Start the vault before the component, in an init module, and connect the component:

```js
// init.js
sap.ui.define(["ui5/odata/vault/Vault"], (Vault) => {
	"use strict";
	Vault.start({ component: "my.app" }).finally(() => {
		sap.ui.require(["sap/ui/core/ComponentSupport"]);
	});
});
```

```js
// Component.js, in init
Vault.connect(this);   // the model "vault"; the OData models refresh when their data has changed
```

The bootstrap loads the library with `data-sap-ui-libs="sap.m,ui5.odata.vault"` and `data-sap-ui-on-init="module:my/app/init"`.
Build with `ui5 build --include-dependency ui5.odata.vault` so the library is part of the result.

### Options of `Vault.start`

| Option | |
|---|---|
| `component` | the component's name: its manifest says what to keep, and all its OData data sources are used (V4 and V2) |
| `services` | instead of `component`: the service addresses, for example `["https://my.server/odata/v4/orders/"]`. The manifest is not read, so `keep` is not used |
| `automatic` | `false`: nothing is loaded or sent without a call |
| `mode` | `"auto"` (default): stored data only while the server cannot be reached. `"local"`: always the stored data; changes wait for `sync()` |
| `headers` | a function returning headers for the vault's own requests, for example `Authorization` |
| `name` | the database's name. Apps on the same origin need different names, or they share one database |
| `store` | another place for the data, see [Where the data is](#where-the-data-is) |

### Behaviour

- At each start, what is kept is loaded in the background.
- While the server cannot be reached, the app works with the stored data. Changes wait on the device.
- When the server is back, the changes are sent. Only what needs a decision stays.
- While changes wait, the app sees the stored data with them, also when it is online again.

### Pages

Two ready pages, both full `sap.f.DynamicPage`s. `OfflineData` shows each entity set with its records, the time of its last sync
and whether changes wait. `Change` shows one unsent change and takes the decision about a conflict. Add the routes to
`manifest.json` (the patterns are yours, the route names are fixed):

```json
"routes": [
	{ "name": "offlineData", "pattern": "offline", "target": "offlineData" },
	{ "name": "offlineChange", "pattern": "offline/{id}", "target": "offlineChange" }
],
"targets": {
	"offlineData": { "id": "offlineData", "path": "ui5.odata.vault", "name": "OfflineData", "level": 1 },
	"offlineChange": { "id": "offlineChange", "path": "ui5.odata.vault", "name": "Change", "level": 2 }
}
```

Add `sap.f` to `libs` too. Open the first with `router.navTo("offlineData")`.

### The model `vault`

A JSON model, one way. It has no words: the app turns the kinds and counts into text in its own i18n.

- `online`, `busy` (for a control's `busy`), `problem` (why the last sync failed)
- `pending` and `conflicts` (numbers), `drafts` (not saved yet)
- `status`: `kind` (`""`, `"offline"`, `"unsent"`, `"toDecide"`), `count`, `state` (for an `ObjectStatus`)
- `sets`: `set`, `with`, `filter`, `rows`, `fetchedAt`, `pending`, `conflicts`, `status` (`kind`: `"synced"`, `"notLoaded"`, `"unsent"`, `"toDecide"`)
- `changes`: `id`, `set`, `title`, `kind`, `state`, `message`, `reasonKey`, `reason` (the server's message), `fields`, `status`

The side navigation's tag shows the status. In XML, with a formatter in the controller:

```xml
<tnt:NavigationListItem key="offlineData" icon="sap-icon://synchronize" text="{i18n>offlineData}">
	<tnt:tag>
		<ObjectStatus inverted="true" state="{vault>/status/state}" visible="{= !!${vault>/status/kind} }"
			text="{ parts: [{path: 'vault>/status/kind'}, {path: 'vault>/status/count'}], formatter: '.tagText' }"/>
	</tnt:tag>
</tnt:NavigationListItem>
```

```js
tagText(kind, count) {
	const bundle = this.getOwnerComponent().getModel("i18n").getResourceBundle();
	return kind === "offline" ? bundle.getText("vaultOffline") : bundle.getText(`vault_${kind}`, [count]);
}
```

With `vault_unsent={0} not sent`, `vault_toDecide={0} to decide` and `vaultOffline=Offline` in the app's i18n. The library's pages use
[formatters.js](ui5/src/ui5/odata/vault/formatters.js) the same way.

### Use in code

```js
const vault = await Vault.ready();
await vault.fetch("Orders", { filter: "status eq 'O'", expand: "items,customer" });
await vault.update();   // everything again
await vault.reset();    // removes it; fails while changes are unsent, unless { force: true }
const { sent, open } = await vault.sync();
await vault.resolve(id, "mine");   // or "server"
```

Fetching a set again replaces what was fetched before. With a `name`, several selections of one set are kept. If several services
have a set of that name, say which: `{ service: "/odata/v4/stock/" }`.

### Changes and conflicts

While the server cannot be reached, creating, changing and deleting works on the stored data and is put on a list. Once the server
is back, the list is sent for all services, then the data is loaded again.

- **Conflicts:** if someone else changed or deleted the record, the change is not sent and waits for a decision (`resolve`).
  Everything else is sent. This needs ETags; without them the last change wins.
- **Refused changes** stay on the list with the server's message. Correct the record, or drop the change.
- **New records** with a GUID key keep the key made on the device. Other keys are made up (large negative numbers, or `$new-…`)
  until the server gives the real one, which then replaces it everywhere.
- **Sending** uses UI5's own OData models, with the ETag the change was based on.
- **Broken connection** while a change is sent: the next sync asks the server whether it arrived. If nobody can tell, the change is
  marked "unclear" and is not sent again unasked.
- A `$batch` change set is all or nothing.

### Supported OData

- `$filter` (comparisons, `and`, `or`, `not`, `in`, `any`, `all`, text and date functions, fields of other sets), `$orderby`,
  `$top`, `$skip`, `$count`, `$select`, `$expand`, `$search` (words and phrases), `$batch`
- `POST`, `PATCH` (V2: `MERGE`), `DELETE`, new records with their items (deep create)
- **Drafts** (CAP, RAP): read and changed offline, kept apart from the saved record. Servers often leave drafts out of a plain list,
  so keep them as a selection: `"Drafts": { "set": "Orders", "filter": "IsActiveEntity eq false", "expand": "items" }`
- **Editing with drafts** (V4, CAP): the service's own Edit, Save and Discard actions work offline, and so do new records. See
  [Drafts on the device](#drafts-on-the-device).
- **Fields that connect two sets:** if the service does not say which fields connect them, the app gets an error for that navigation
  until the next sync. For a choice that depends on a field, keep the whole set and filter it: `Assortment?$filter=customer eq 2`.
- **Files** (V4) named in `media`: a control bound to the field gets a `data:` link, and `GET Products(1)/image` returns the file.
  A file that was not loaded is an error. A file is loaded again only when its row's ETag changed; without ETags, every time.
- **Anything else** (`$apply`, functions, actions) gets an error that names it, never a wrong result.
- Text is sorted by character code, as most databases do.

### Uploads

Uploads (V4): `PUT Products(1)/image` with the file, and `DELETE` to remove it. A `FileUploader` with `httpRequestMethod="Put"`,
`sendXHR="true"` and `useMultipart="false"` does this.

- A photo taken offline is shown at once and waits like any other change. It is sent in a request of its own, after the record's other
  changes. Of several for one field, only the last is sent.
- If the record changed on the server meanwhile, it is a conflict. Without ETags nobody notices.
- In a draft, the upload belongs to the draft and is sent when the person saves it.

### Drafts on the device

An app that edits with drafts calls the same actions as before. Without the server, the vault does them:

- **Edit** copies the record with its items. Expand the items, so they are on the device.
- **The draft stays on the device** until it is saved or discarded, also across a restart. Nothing is sent. `drafts` in the model has the number.
- **Save** compares the draft with the record. The sync sends the differences the service's way: its Edit, the changes, the files, its Save.
  If anything is refused, the draft is discarded and the record stays as it was.
- **Conflicts** are checked for the whole record, also when only an item changed.
- Checks and values the service computes come only with the sync. If it refuses the record, edit and save again.

A draft started on the server can be finished offline if it is on the device: its changes are sent first, then it is saved there.
Until it is sent, the record cannot be edited again. Services with a discard action of their own (RAP) get an error offline.

### Where the data is

Stores are small objects with `all`, `write` and `close` (see [memory.js](ui5/src/ui5/odata/vault/core/store/memory.js)).

| Store | |
|---|---|
| `indexedDbStore(name)` | the default, in every browser. Several windows of the app can be open. The browser may delete the data when storage runs low |
| `sqliteStore(name)` | for an app packaged with Capacitor, with [@capacitor-community/sqlite](https://github.com/capacitor-community/sqlite). The system does not clean it up |
| your own | `Vault.start({ store })` |

If the data is deleted, the loaded data can be loaded again. **Changes not sent yet are lost.**

**The vault does not encrypt the data.** Anyone who can read the browser profile or the device's files can read it. Fetch only what may be on
the device, and call `reset()` at sign-out. The SQLite plugin can encrypt: `store: sqliteStore("my-app", { encrypted: true })`, after the app
gives the plugin a secret (`setEncryptionSecret`).

### Limits

- Not offline: V2 files, uploads as a form or as base64 in JSON, `PUT` of records, links to other records (`@odata.bind`, `$links`).
  Fiori elements apps are not tested.
- All stored rows are held in memory, files too. Keep to thousands of rows, not a whole system. Keep images small: each file is a
  request of its own and takes about a third more space than on the server.
- A page whose Content Security Policy limits images must allow `img-src data:`.
- The vault keeps data, not the app. To start without a server, the app's files must be on the device: packaged, or kept by a service worker.
- Changes are sent only while the app is open.
- If the app comes from another origin than its data, the server must allow it (CORS), or the requests go through native HTTP
  (Capacitor's `CapacitorHttp`).

## Recording

Records the OData data an app reads (V2 and V4, `$batch` included) as files for SAP's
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

```js
import { watchFrameData } from "ui5-odata-vault/record";

const data = watchFrameData(frame);        // an app in a frame of the same origin, before the app loads
const { services } = await data.finish();
```

### What is recorded

- **Where:** per OData data source of the manifest: `metadata.xml` (the manifest's `localUri`, else `localService/<dataSource>/`) and
  `data/<EntitySet>.json`, an array of rows.
- **The state before the changes:** the first value read of a field wins. Entities created while recording are left out. Fields first
  read after an entity changed are listed in `afterChange`.
- **Existing files** are merged, and the latest recording wins: recorded values replace the ones there, missing fields are added,
  `metadata.xml` is replaced when it differs. Rows and fields not read stay.
- **Actions:** an app's action becomes an `executeAction` in `<EntitySet>.js`. An existing file is never overwritten.
- **Drafts** (V4): only active entities.
- **Filters:** only rows the app actually read are recorded. Load a list once without filters if your tests filter it.

Recorded data is whatever the system showed: check it for personal data before committing it.

## License

[PolyForm Noncommercial 1.0.0](LICENSE.md): free for non-commercial use.
