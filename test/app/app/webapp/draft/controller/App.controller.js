sap.ui.define(["sap/ui/Device", "sap/ui/core/mvc/Controller"], (Device, Controller) => {
	"use strict";

	/** Pages without an item of their own */
	const PARENTS = { order: "orders", offlineChange: "offlineData" };

	return Controller.extend("shop.orders.draft.controller.App", {
		onInit() {
			this.getOwnerComponent().getRouter().attachRouteMatched((event) => {
				const name = event.getParameter("name");
				this.byId("navigation").setSelectedKey(PARENTS[name] ?? name);
				if (Device.system.phone) {
					this.byId("toolPage").setSideExpanded(false); // it covers the page
				}
			});
		},

		onMenu() {
			this.byId("toolPage").toggleSideContentMode();
		},

		onNavigate(event) {
			this.getOwnerComponent().getRouter().navTo(event.getParameter("item").getKey());
		}
	});
});
