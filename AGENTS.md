# ui5-odata-vault

Records the OData data a UI5 app reads. `src/record/` runs in Node and in a browser: no Node modules, no build step.

- OpenUI5 only, nothing that needs SAPUI5. No login code.
- Unsupported OData gives a clear error, never a wrong result.
- `test/unit/traffic/`: real traffic of a test system with sample data.

```sh
npm run lint
npm run types          # type declarations; also checks the JSDoc types
oven run npm test
```

CI publishes to npm on a push to main when the version is new.
