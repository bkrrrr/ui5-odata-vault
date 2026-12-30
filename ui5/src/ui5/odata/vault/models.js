// The UI5 models the vault works with: their requests carry a header of the vault, so that they reach the server
// while the app's are answered from the device.
sap.ui.define([], () => {
	"use strict";

	const load = (name) => new Promise((resolve, reject) => {
		sap.ui.require([name], resolve, reject);
	});
	let documents = 0;

	return {
		/** A service's metadata: V4 as ODataMetaModel#requestData gives it, V2 as ODataModel#getServiceMetadata */
		async requestMetadata({ serviceUrl, version, headers }) {
			if (version === "2.0") {
				const ODataModel = await load("sap/ui/model/odata/v2/ODataModel");
				// V2 models share their metadata by its address: this one must not get another version
				const metadataUrlParams = { "vault-document": String(++documents) };
				const model = new ODataModel({ serviceUrl, headers, metadataUrlParams, tokenHandling: false });
				await model.metadataLoaded(true);
				const metadata = model.getServiceMetadata();
				model.destroy();
				return metadata;
			}
			const ODataModel = await load("sap/ui/model/odata/v4/ODataModel");
			const model = new ODataModel({ serviceUrl, httpHeaders: headers });
			const metadata = await model.getMetaModel().requestData();
			model.destroy();
			return metadata;
		}
	};
});
