# ui5-odata-vault

Offline data for UI5 apps, and a recorder for the OData data an app reads.

- `src/record/` (recorder) and `src/vault/` (offline data): ES modules for Node and browsers, no dependencies.
- `ui5/src/`: the UI5 library `ui5.odata.vault`. Its `core.js` is `src/vault` in one file, made by `npm run build`.
- `test/app/`: a CAP service with a UI5 app, `shop.orders`, that must not know about the vault. `offline/` is a second
  component around it with the vault's controls, `v2/` an app with an OData V2 model.
- `src/vault/dialect/`: the stored rows and the engine are V4; `v2.js` translates requests, answers and changes.

## Rules

- Target neutral: browser, PWA and packaged apps are equal. What only one of them has goes into a store or stays out.
- OpenUI5 only, nothing that needs SAPUI5. No login code.
- Unsupported OData gives a clear error, never a wrong result. The engine answers like the server: add each new query
  to the list in `test/unit/engine.spec.js` (V2: `v2.spec.js`), which compares both.
- UI5: views and dialogs in XML (views, fragments), logic in their controllers, no controls built in JavaScript, no
  custom CSS. Library texts in English and German.
- `test/unit/traffic/`: real traffic of a test system with sample data.

```sh
npm run lint
npm run types          # type declarations; also checks the JSDoc types
oven run npm test
```

CI publishes to npm on a push to main when the version is new.
