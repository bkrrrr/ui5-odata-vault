// Fetches an entity set's rows for offline use; with filterDialog the person says which.
sap.ui.define(["sap/m/ButtonRenderer", "./VaultButton", "./Vault"], (ButtonRenderer, VaultButton, Vault) => {
	"use strict";

	/**
	 * @class ui5.odata.vault.FetchButton
	 * @extends ui5.odata.vault.VaultButton
	 */
	return VaultButton.extend("ui5.odata.vault.FetchButton", {
		metadata: {
			library: "ui5.odata.vault",
			properties: {
				/** The entity set, for example "Orders" */
				entitySet: { type: "string", defaultValue: "" },
				/** OData $filter that always applies */
				filter: { type: "string", defaultValue: "" },
				/** OData $expand: what to keep with the rows, for example "items,customer" */
				expand: { type: "string", defaultValue: "" },
				/** The service's address, if several services have the entity set */
				service: { type: "string", defaultValue: "" },
				/** Whether to ask for a filter first */
				filterDialog: { type: "boolean", defaultValue: false },
				/** The fields the dialog offers; without them, all fields a person can filter by */
				filterFields: { type: "string[]", defaultValue: [] }
			}
		},
		renderer: ButtonRenderer,

		init() {
			VaultButton.prototype.init.call(this);
			this.setText(this.getBundleText("fetch"));
			this.setIcon("sap-icon://download");
		},

		async start() {
			if (!this.getFilterDialog()) {
				return this.run();
			}
			this.setBusy(true);
			try {
				const [FilterDialog, vault] = await Promise.all([this._loadDialog(), Vault.ready()]);
				const wanted = this.getFilterFields();
				const fields = await vault.fields(this.getEntitySet(), this.getService() || undefined);
				const offered = wanted.length
					? wanted.map((name) => fields.find((f) => f.name === name)).filter(Boolean)
					: fields;
				FilterDialog.open(this, offered, (filter) => this.run(filter));
			} catch (error) {
				await this.run(() => Promise.reject(error)); // shown like any other failure
			} finally {
				this.setBusy(false);
			}
			return undefined;
		},

		_loadDialog() {
			return new Promise((resolve, reject) => {
				sap.ui.require(["ui5/odata/vault/FilterDialog"], resolve, reject);
			});
		},

		work(vault, chosen = "") {
			if (typeof chosen === "function") {
				return chosen();
			}
			const filter = [this.getFilter(), chosen].filter(Boolean).map((f) => `(${f})`).join(" and ");
			return vault.fetch(this.getEntitySet(), {
				filter, expand: this.getExpand(), service: this.getService() || undefined
			});
		}
	});
});
