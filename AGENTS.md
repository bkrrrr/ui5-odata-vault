# ui5-odata-vault

Offline data for UI5 apps, and a recorder for the OData data an app reads.

- `src/record/`: the recorder, ES modules for Node and browsers, no dependencies. What it shares with the library is in the
  library only (`core/multipart.js`, `core/urlPath.js`), imported by `shared.js`.
- `ui5/src/`: the UI5 library `ui5.odata.vault`, published as it is; an app's own UI5 Tooling builds it. `core/` is the offline
  data without UI5: its modules only need `sap.ui.define`.
- `npm run build` builds the test app and the library with UI5 Tooling (`test/app/app/dist`). The browser tests use that build.
- What UI5 can do is done by UI5: `ui5/src/ui5/odata/vault/models.js` wraps its OData models for the vault. Their requests carry
  a header (`OWN_HEADER`) that keeps them apart from the app's.
- The recorder also runs without UI5, so it has a small `$metadata` parser of its own (`src/record/metadata.js`).
- `test/app/`: a CAP service with a UI5 app, `shop.orders`. Its pages for orders and stock must not know about the vault:
  only the manifest, `init.js`, the component, the side navigation and the routes to "Offline Data" do. `v2/` is an app with an
  OData V2 model, `draft/` one that edits with drafts.
  `srv/drafts.cds` has orders and products with drafts, for `drafts.spec.js`, `local-drafts.spec.js`, `server-drafts.spec.js` and
  `uploads.spec.js` in `test/unit/writing/`; `srv/pictures.cds` rows with images, for `media.spec.js` and `uploads.spec.js`.
- `core/`: `Vault.js` is the API; `AppRequests.js` decides who answers a request; `Turns.js` lets one work at a time;
  `Service.js` holds what is stored of one service; `Remote.js` talks to the server and to UI5's models; `Loader.js` knows what
  to load and `load.js` fetches it; `LocalAnswer.js` answers from the stored rows with
  `engine.js` (reading) and `write.js` (`rows.js`, `drafts.js`); `state.js` makes the model `vault`.
- Stored rows never change offline. Changes are a list (`Changes.js`), and `overlay.js` lays them over the rows: what the app sees.
- `core/sync/`: `send.js` takes the changes group by group, `requests.js` says what they are for UI5's models, `draft.js` sends
  saved drafts through the service's actions, `check.js` asks the server about conflicts and lost answers.
- `core/dialect/`: the stored rows and the engine are V4; `v2.js` translates requests, answers and changes.

## Rules

- Target neutral: browser, PWA and packaged apps are equal. What only one of them has goes into a store or stays out.
- OpenUI5 only, nothing that needs SAPUI5. No login code.
- Unsupported OData gives a clear error, never a wrong result. The engine answers like the server: add each new query
  to the list in `test/unit/engine.spec.js` (V2: `v2.spec.js`), which compares both.
- The vault works by itself. What a person needs to see or decide is on the pages
  `OfflineData` and `Change`, nothing in the app's header.
- No custom controls: standard ones, bound to the model `vault` (`busy` too, never `setBusy`).
- Pages follow the SAP Fiori design guidelines: `DynamicPage`, actions for the page in its title, decisions in the
  footer, tables with a title, a row opens a page of its own. Texts for people, no technical paths.
- UI5: one list per page; views and dialogs in XML (views, fragments), logic in their controllers, no controls built in JavaScript, no
  custom CSS. Library texts in English and German.
- What a person does in the app is tested with features (`test/features/`) and the steps of `ui5-playwright-gherkin`. Own
  steps (`test/steps/`) only for the network, the server and the file to choose and what an image shows; no CSS selectors.
- The library only runs in browsers, and so do its tests: `openVault(page)` (`test/unit/vault.js`) starts a vault in a page
  without an app, and the test is the app. No simulated browser. Broken networks are Playwright routes (`test/unit/network.js`).
- ESLint limits the size and complexity of functions: split them, no disable comments. Names explain the code; comments only for
  the public API and for what a server or UI5 does unexpectedly.
- New code comes with tests that run it. What a test cannot reach is dead code: remove it. Only a catch block nobody can
  provoke gets `/* v8 ignore next */`.
- `test/unit/traffic/`: real traffic of a test system with sample data.

```sh
npm run lint
npm run types          # type declarations; also checks the JSDoc types
oven run npm test
npm run coverage       # all tests, and which code they run: test-results/coverage/index.html; fails below 98 % of the lines
```

CI publishes to npm on a push to main when the version is new.
