// The changes that are not sent yet, one by one: what was changed, what the server has, and what to do about it.
sap.ui.define([
	"sap/m/Button", "sap/m/CustomListItem", "sap/m/Dialog", "sap/m/FlexBox", "sap/m/List", "sap/m/MessageBox",
	"sap/m/ObjectStatus", "sap/m/Text", "sap/m/Title", "sap/m/VBox", "sap/m/library", "sap/ui/Device",
	"sap/ui/core/Lib", "sap/ui/core/library", "./Vault"
], (Button, CustomListItem, Dialog, FlexBox, List, MessageBox, ObjectStatus, Text, Title, VBox, mobile, Device,
	Library, core, Vault) => {
	"use strict";

	const { ButtonType, FlexJustifyContent, FlexWrap, ListSeparators } = mobile;
	const { ValueState } = core;
	const text = (key, values) => Library.getResourceBundleFor("ui5.odata.vault").getText(key, values);
	const STATES = { pending: ValueState.Information, conflict: ValueState.Error, rejected: ValueState.Error,
		unclear: ValueState.Warning };
	let current = null;

	const show = (value) => (value === null || value === undefined || value === "" ? "–" : String(value));

	function reason({ state, deleted, message }) {
		if (state === "conflict") {
			return text(deleted ? "conflictDeleted" : "conflictChanged");
		}
		return state === "unclear" ? text("unclearReason") : message;
	}

	function fieldText({ label, mine, server }, state) {
		return state === "conflict"
			? text("fieldConflict", [label, show(mine), show(server)])
			: text("field", [label, show(mine)]);
	}

	/** The buttons of a change: [text, choice, type] */
	function choices({ state, deleted }) {
		const drop = [text(state === "conflict" ? "takeServer" : "discard"), "server", ButtonType.Default];
		if (state === "pending" || deleted) {
			return [drop];
		}
		return [[text(state === "conflict" ? "keepMine" : "sendAgain"), "mine", ButtonType.Emphasized], drop];
	}

	function item(change, decide) {
		const why = reason(change);
		return new CustomListItem({
			content: new VBox({
				items: [
					new Title({ text: text(`kind_${change.kind}`, [change.set, change.title]), wrapping: true }),
					new ObjectStatus({ text: text(change.state), state: STATES[change.state] }),
					...why ? [new Text({ text: why })] : [],
					...change.fields.map((field) => new Text({ text: fieldText(field, change.state) })),
					new FlexBox({
						justifyContent: FlexJustifyContent.End,
						wrap: FlexWrap.Wrap,
						items: choices(change).map(([label, choice, type]) =>
							new Button({ text: label, type, press: () => decide(change.id, choice) }))
					})
				]
			}).addStyleClass("sapUiSmallMargin")
		});
	}

	return {
		/** @param {ui5.odata.vault.VaultButton} opener  the dialog belongs to it, and it says when data has changed */
		open(opener) {
			if (current) {
				return; // the Sync button inside it
			}
			sap.ui.require(["ui5/odata/vault/SyncButton"], (SyncButton) => {
				const decide = async (id, choice) => {
					current.setBusy(true);
					try {
						await (await Vault.ready()).resolve(id, choice);
						opener.fireDone();
					} catch (error) {
						MessageBox.error(error.message);
					} finally {
						current?.setBusy(false);
					}
				};
				current = new Dialog({
					title: text("changesTitle"),
					contentWidth: "36rem",
					stretch: Device.system.phone,
					content: new List({
						showSeparators: ListSeparators.Inner,
						noDataText: text("noChanges"),
						items: {
							path: "vault>/changes",
							factory: (id, context) => item(context.getObject(), decide)
						}
					}),
					beginButton: new SyncButton({ type: ButtonType.Emphasized, done: () => opener.fireDone() }),
					endButton: new Button({ text: text("close"), press: () => current.close() }),
					afterClose: () => {
						current.destroy();
						current = null;
					}
				});
				current.setModel(Vault.getModel(), "vault");
				current.setBusyIndicatorDelay(0);
				opener.addDependent(current);
				current.open();
			});
		}
	};
});
