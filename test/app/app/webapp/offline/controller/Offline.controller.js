sap.ui.define(["sap/ui/core/mvc/Controller"], (Controller) => {
	"use strict";

	return Controller.extend("shop.offline.controller.Offline", {
		/** The data has changed: the app reads it again */
		onRefresh() {
			const app = this.byId("app").getComponentInstance();
			app.getModel().refresh();
			app.getModel("stock").refresh();
		}
	});
});
