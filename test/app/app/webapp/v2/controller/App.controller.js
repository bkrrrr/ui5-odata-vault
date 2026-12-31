sap.ui.define(["sap/ui/Device", "sap/ui/core/mvc/Controller"], (Device, Controller) => {
	"use strict";

	return Controller.extend("shop.orders.v2.controller.App", {
		onInit() {
			this.getOwnerComponent().getRouter().attachRouteMatched((event) => {
				const name = event.getParameter("name");
				this.byId("navigation").setSelectedKey(name === "offlineChange" ? "offlineData" : name);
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
