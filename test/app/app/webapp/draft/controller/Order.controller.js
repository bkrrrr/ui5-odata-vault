// An order: the saved one is shown, its draft is edited. The service's own actions lead from one to the other.
sap.ui.define(["sap/m/MessageBox", "sap/ui/core/mvc/Controller"], (MessageBox, Controller) => {
	"use strict";

	const SERVICE = "DraftService";

	return Controller.extend("shop.orders.draft.controller.Order", {
		onInit() {
			this._router = this.getOwnerComponent().getRouter();
			this._router.getRoute("order").attachPatternMatched((event) => {
				this.getView().bindElement(`/Orders${event.getParameter("arguments").key}`);
			});
		},

		onEdit() {
			return this._run(async (order) => {
				await this._action("draftEdit", order, { PreserveChanges: true });
				this._show(order.getProperty("ID"), false);
			});
		},

		onSave() {
			return this._run(async (order) => {
				const id = order.getProperty("ID");
				await this._action("draftActivate", order);
				this._show(id, true);
			});
		},

		onCancel() {
			const bundle = this.getOwnerComponent().getModel("i18n").getResourceBundle(), discard = bundle.getText("discard");
			MessageBox.confirm(bundle.getText("discardQuestion"), {
				actions: [discard, MessageBox.Action.CANCEL],
				emphasizedAction: discard,
				onClose: (action) => {
					if (action === discard) {
						this._run(async (order) => {
							const [ID, wasSaved] = await order.requestProperty(["ID", "HasActiveEntity"]);
							await order.delete();
							if (wasSaved) {
								this._show(ID, true);
							} else {
								this.onBack();
							}
						});
					}
				}
			});
		},

		onAddItem() {
			const items = this.byId("items").getBinding("items");
			const last = Math.max(0, ...items.getAllCurrentContexts().map((item) => item.getProperty("position")));
			items.create({ position: last + 10 }, false, true); // at the end
		},

		onDeleteItem(event) {
			const item = event.getParameter("listItem").getBindingContext();
			return this._run(() => item.delete());
		},

		onBack() {
			this._router.navTo("orders", {}, true);
		},

		async _action(name, order, parameters = {}) {
			const action = order.getModel().bindContext(`${SERVICE}.${name}(...)`, order);
			for (const [parameter, value] of Object.entries(parameters)) {
				action.setParameter(parameter, value);
			}
			await action.invoke();
		},

		_show(id, isSaved) {
			this._router.navTo("order", { key: `(ID=${id},IsActiveEntity=${isSaved})` }, true);
		},

		async _run(work) {
			try {
				await work(this.getView().getBindingContext());
			} catch (error) {
				MessageBox.error(error.message);
			}
		}
	});
});
