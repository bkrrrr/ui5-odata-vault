sap.ui.define([], () => {
	"use strict";

	return {
		/** Marks the requests of the vault's own models: its value is the vault's id, and the server never sees it */
		OWN_HEADER: "x-ui5-odata-vault",
		/** Of a $metadata document the vault answers with */
		METADATA_HEADERS: { "Content-Type": "application/xml", "OData-Version": "4.0" }
	};
});
