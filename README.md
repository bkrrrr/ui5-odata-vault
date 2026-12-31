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

UI5 Tooling finds the library `ui5.odata.vault` in it. In your `manifest.json`, add it to `sap.ui5/dependencies/libs`,
and say what to keep, per data source and entity set:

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

`filter` and `expand` are written as the service wants them: `substringof('desk',title)` for V2. Expand what your app
shows together with the rows: what was never loaded cannot be shown offline. The app then gets an error that names it, not
an empty list.

To keep two selections of one set, give them names: `"Drafts": { "set": "Orders", "filter": "IsActiveEntity eq false" }`.

Images and other files (V4, `Edm.Stream`) are loaded if you name them: `"media": ["image"]`, or `["items/photo"]` for
expanded rows. An `Image` bound to `{image}` then shows them offline too.

Start the vault before your component, in an init module:

```html
<script id="sap-ui-bootstrap" ... data-sap-ui-libs="sap.m,ui5.odata.vault"
	data-sap-ui-on-init="module:my/app/init"></script>
```

With the library in `data-sap-ui-libs`, a built app loads it as one file. Build with
`ui5 build --include-dependency ui5.odata.vault`, so that it is part of the result.

```js
// init.js
sap.ui.define(["ui5/odata/vault/Vault"], (Vault) => {
	"use strict";
	Vault.start({ component: "my.app" }).finally(() => {
		sap.ui.require(["sap/ui/core/ComponentSupport"]);   // the app, as before
	});
});
```

And in the component's `init`:

```js
Vault.connect(this);   // the model "vault"; and your OData models are refreshed when their data has changed
```

That is all. From now on, by itself:

- At each start, what you want to keep is loaded, in the background.
- While the server cannot be reached, the app works with it. Changes wait.
- When the server is back, the changes are sent. Only what needs a person's decision stays.

| Option | |
|---|---|
| `component` | your component's name: its `manifest.json` says what to keep, and all its OData data sources are used, one or many, V4 and V2 |
| `automatic` | `false`: nothing is loaded or sent without a call |
| `services` | instead of `component`: their addresses: `["https://my.server/odata/v4/orders/"]` |
| `mode` | `"auto"` (default): the stored data only while the server cannot be reached. `"local"`: always, for what is stored; changes wait for a call of `sync()` |
| `headers` | a function that returns headers for the vault's own requests, for example an `Authorization` |
| `name` | the database's name, if several apps share an origin |
| `store` | another place for the data, see [Where the data is](#where-the-data-is) |

### The page "Offline Data"

Two ready pages. `OfflineData` shows what is on the device: each entity set with its number of records, when it was
synced and whether changes wait. People can sync at once and remove everything. A press on an unsent change opens
`Change`, which compares both values and takes the decision about a conflict. Add them to the routes of your
`manifest.json`; the patterns are yours, the names of the routes are fixed:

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

Both are full pages (`sap.f.DynamicPage`): add `sap.f` to your `libs` too, and open the first with
`router.navTo("offlineData")`.

The model `vault` has a text for when there is something to say: "Offline", "2 not sent", "1 to decide". It fits as the
`tag` of a side navigation's item:

```xml
<tnt:NavigationListItem key="offlineData" icon="sap-icon://synchronize" text="Offline Data">
	<tnt:tag>
		<ObjectStatus inverted="true" text="{vault>/status/text}" state="{vault>/status/state}"
			visible="{= !!${vault>/status/text} }"/>
	</tnt:tag>
</tnt:NavigationListItem>
```

For a page of your own, bind to this model and call the vault (below). It is a JSON model with `online`, `busy` (for a
control's `busy`), `problem` (why the last sync failed),
`sets` (`set`, `with`, `filter`, `rows`, `fetchedAt`, `pending`, `conflicts`, `status`), `pending` and `conflicts`
(numbers), `drafts` (not saved yet) and `changes` (`id`, `set`, `title`, `kind`, `state`, `message`, `fields`, `status`). A `status` has a `text` and
a `state` for an `ObjectStatus`.

### Fetch, update, reset

```js
const vault = await Vault.ready();
await vault.fetch("Orders", { filter: "status eq 'O'", expand: "items,customer" });
await vault.update();   // everything again
await vault.reset();    // removes it; fails while changes are unsent, unless { force: true }
```

Fetching a set again replaces what was fetched before. With a `name`, several selections of one set are kept. For a set of
the manifest, the filter narrows the one there, and stays.

If several services have a set of that name, say which: `{ service: "/odata/v4/stock/" }`.

### Change and sync

While the server cannot be reached, creating, changing and deleting works on the stored data and is put on a list.
Once the server is back, the list is sent, for all services, then everything is loaded again. `sync()` does it at once:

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
- **Changes are sent by UI5's own OData models**, with the version (ETag) the change was based on.
- **If the connection breaks** while a change is being sent, the next sync asks the server whether it arrived. If
  nobody can tell, the change is marked "unclear" and never sent again unasked.
- A `$batch` change set stays together: all of it is done or none.

### What works offline

- `$filter` (comparisons, `and`, `or`, `not`, `in`, `any`, `all`, text and date functions, fields of other sets),
  `$orderby`, `$top`, `$skip`, `$count`, `$select`, `$expand`, `$search` (words and phrases), `$batch`
- `POST`, `PATCH` (V2: `MERGE`), `DELETE`, new records with their items (deep create)
- **Drafts** (CAP, RAP) can be read and changed: a draft and its saved record are kept apart, with their own items. Servers
  often leave drafts out of a plain list, so keep them as a selection of their own:
  `"Drafts": { "set": "Orders", "filter": "IsActiveEntity eq false", "expand": "items" }`
- **Editing with drafts** (V4, CAP): the service's own actions for Edit, Save and Discard work, and so do new records. See
  [Drafts on the device](#drafts-on-the-device)
- **What belongs to a changed record:** if the service does not say which fields connect two sets, only the server knows,
  so after a change the app gets an error for that navigation until the next sync. For a choice that depends on a
  field, like the products a customer may order, keep the whole set and filter it: `Assortment?$filter=customer eq 2`
- **Images and files** (V4) named in `media`: a control bound to the field gets a `data:` link, and `GET Products(1)/image` the
  file. One that was not loaded is an error, not an empty image. A file is only loaded again when the ETag of its row
  has changed; without ETags, each time. If the server refuses one, the console says so and the rest is kept
- **Uploads** (V4): `PUT Products(1)/image` with the file, and `DELETE` to remove it, as a `FileUploader` with
  `httpRequestMethod="Put"`, `sendXHR="true"` and `useMultipart="false"` does. See [Uploads](#uploads)
- Anything else, for example `$apply`, functions and actions, gets an error that names it, never a wrong result
- Text is sorted by character code, as most databases do. A server with a language's own order sorts differently

### Uploads

A photo that is taken offline is shown at once and waits on the device like any other change. Refresh the binding after the
upload, as with a server.

- It is sent as it is, in a request of its own, after the record's other changes. Of several for one field only the last is sent.
- If the record changed on the server meanwhile, it is a conflict for the person to decide. Without ETags nobody can notice.
- In a draft, also in one of its items, it belongs to the draft and is sent with it once the person has saved it.

### Drafts on the device

An app that edits with drafts calls the same actions as before. Without the server, the vault does them:

- **Edit** copies the record with its items. The items must be on the device, so `expand` them.
- **The draft stays on the device** until the person saves or discards it, also over a restart. Nothing is sent, and nobody
  else is kept from editing the record. `drafts` in the model `vault` has their number.
- **Save** compares the draft with what was there. The sync takes the differences the service's own way: its Edit, the
  changes, the files, its Save. If anything is refused, the draft is discarded there and the record stays as it was.
- **Conflicts** are noticed for the whole record: also if someone else only changed an item. If someone is editing it, the
  change waits for a later sync.
- Checks and values that the service makes come only with the sync. If it refuses the record, edit and save it again.

As long as there is a draft on the device, the app works with the stored data, as it does while changes wait.

**A draft that was started on the server** can be finished offline if it is on the device (see `Drafts` above): its
changes are sent first, then it is saved there. If one of them is not taken, or the service refuses to save, it stays a draft.
Until it is sent, the record cannot be edited again.

Not yet: services with a discard action of their own (RAP). They get an error offline.

### Where the data is

In a store, a small object with `all`, `write` and `close` (see [memory.js](ui5/src/ui5/odata/vault/core/store/memory.js)):

| Store | |
|---|---|
| `indexedDbStore(name)` | The default, works everywhere. Several windows of the app can be open. The vault asks the browser to keep the data; it decides itself, so it may still delete it when storage runs low |
| `sqliteStore(name)` | For an app packaged with Capacitor. Used by itself if [@capacitor-community/sqlite](https://github.com/capacitor-community/sqlite) is there. The system does not clean it up. Not yet tried on a device |
| your own | `Vault.start({ store })` |

If the data is deleted, what was loaded can be loaded again; **changes that are not sent yet are lost**.

**The data is stored unencrypted.** Fetch only what may lie on the device, and call `reset()` when a user signs out.
The SQLite plugin can encrypt: give it a secret, then `store: sqliteStore("my-app", { encrypted: true })`, from
`ui5/odata/vault/core`.

### Good to know

- Not possible offline: files of V2 services, uploads as a form or as base64 in JSON, `PUT` of records, links to other records (`@odata.bind`, `$links`). Apps made with Fiori elements are not tested.
- All stored rows are held in memory, files too. Thousands of rows are fine; do not fetch a whole system. Keep small
  images, not original photos: each file is a request of its own, and takes a third more space than on the server. The same
  goes for photos that wait to be sent: make them smaller before the upload.
- A page whose Content Security Policy limits images must allow `img-src data:`.
- The vault keeps data, not the app. To start without a server, the app's own files must be on the device: packaged
  with it, or kept by a service worker.
- Changes are sent only while the app is open.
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
