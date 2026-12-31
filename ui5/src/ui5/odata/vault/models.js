// The UI5 models the vault works with: their requests carry a header of the vault, so that they reach the server
// while the app's are answered from the device.
sap.ui.define([
	"sap/ui/core/Messaging",
	"sap/ui/core/message/MessageType",
	"sap/ui/model/odata/ODataUtils",
	"sap/ui/model/odata/v4/ODataUtils"
], (Messaging, MessageType, V2Utils, V4Utils) => {
	"use strict";

	const GROUP = "vault";
	let documents = 0;

	const load = (name) => new Promise((resolve, reject) => {
		sap.ui.require([name], resolve, reject);
	});

	/** What the model reported goes to the vault, not to the app's messages */
	function takeMessages(model) {
		const messages = Messaging.getMessageModel().getObject("/").filter((m) => m.getMessageProcessor() === model);
		Messaging.removeMessages(messages);
		return messages;
	}

	async function createV2({ serviceUrl, headers }) {
		const ODataModel = await load("sap/ui/model/odata/v2/ODataModel");
		// V2 models share their metadata by its address: this one must not get another version
		const metadataUrlParams = { "vault-document": String(++documents) };
		const model = new ODataModel({
			serviceUrl, headers, metadataUrlParams, defaultUpdateMethod: "MERGE", refreshAfterChange: false, withCredentials: true
		});
		model.setDeferredGroups([GROUP]);
		await model.metadataLoaded(true).catch(() => {
			throw new Error(`The $metadata of ${serviceUrl} cannot be read`);
		});
		return model;
	}

	async function createV4({ serviceUrl, headers }) {
		const ODataModel = await load("sap/ui/model/odata/v4/ODataModel");
		return new ODataModel({
			serviceUrl, httpHeaders: headers, groupId: "$direct", updateGroupId: GROUP, withCredentials: true
		});
	}

	const v2Requests = {
		create: (model, { path, body }, options) => model.create(`/${path}`, body, options),
		update: (model, { path, body, etag }, options) => model.update(`/${path}`, body, { ...options, eTag: etag }),
		delete: (model, { path, etag }, options) => model.remove(`/${path}`, { ...options, eTag: etag })
	};

	const v2Error = ({ statusCode, message, responseText }) => {
		let told = null;
		try {
			told = JSON.parse(responseText).error.message;
		} catch { /* not from the service */ }
		return { status: Number(statusCode) || 0, message: told?.value ?? told ?? message };
	};

	async function sendV2(model, requests) {
		const answers = requests.map((request) => new Promise((resolve) => {
			v2Requests[request.kind](model, request, {
				groupId: GROUP, changeSetId: GROUP,
				success: (_, { body }) => resolve({ row: body ? JSON.parse(body) : null }),
				error: (error) => resolve({ error: v2Error(error) })
			});
		}));
		const failure = await new Promise((resolve) => {
			model.submitChanges({
				groupId: GROUP, success: () => resolve(null), error: (error) => resolve(v2Error(error))
			});
		});
		if (failure) return { failure };
		const all = await Promise.all(answers);
		return { error: all.find(({ error }) => error)?.error, rows: all.map(({ row }) => row) };
	}

	async function contextOf(model, { path }) {
		const context = model.bindContext(`/${path}`).getBoundContext();
		await context.requestObject();
		return context;
	}

	const v4Requests = {
		async create(model, { path, body }) {
			const list = model.bindList(`/${path}`), context = list.create(body, true);
			await context.created();
			const row = context.getObject();
			// a new list locks its group until the next renderings, and the model's headers with it
			list.destroy();
			return row;
		},
		update(model, { body, etag }, context) {
			const changes = Object.entries(body).map(([name, value]) => context.setProperty(name, value));
			return Promise.all(changes).then(() => {
				const row = { ...context.getObject() };
				if (row["@odata.etag"] === etag) delete row["@odata.etag"]; // the server did not say the new one
				return row;
			});
		},
		delete: (model, request, context) => context.delete(GROUP).then(() => null),
		async action(model, { action, parameters = {} }, context) {
			const operation = model.bindContext(`${action}(...)`, context);
			for (const [name, value] of Object.entries(parameters)) operation.setParameter(name, value);
			await operation.invoke(GROUP);
			return operation.getBoundContext().getObject();
		}
	};

	const v4Error = ({ status, message, cause }) => (
		{ status: status ?? cause?.status ?? 0, message: cause?.message ?? message });

	async function sendV4(model, requests) {
		const contexts = await Promise.all(requests.map((r) => (r.kind === "create" ? null : contextOf(model, r))));
		const answers = requests.map((request, i) => v4Requests[request.kind](model, request, contexts[i]));
		for (const answer of answers) answer.catch(() => {});
		try {
			await model.submitBatch(GROUP);
		} catch (error) {
			return { failure: v4Error(error) };
		}
		// a success may bring messages too
		const message = takeMessages(model).find((m) => m.getType() === MessageType.Error);
		if (message) {
			return { error: { status: message.getTechnicalDetails().httpStatus, message: message.getMessage() } };
		}
		return { rows: await Promise.all(answers) };
	}

	return {
		/** A service's metadata: V4 as ODataMetaModel#requestData gives it, V2 as ODataModel#getServiceMetadata */
		async requestMetadata({ serviceUrl, version, headers }) {
			const isV4 = version === "4.0", model = await (isV4 ? createV4 : createV2)({ serviceUrl, headers });
			const metadata = isV4 ? await model.getMetaModel().requestData() : model.getServiceMetadata();
			model.destroy();
			return metadata;
		},

		/** A model to send changes with; after an error a new one, since it would try the same changes again */
		connect({ serviceUrl, version, headers }) {
			const isV4 = version === "4.0", create = isV4 ? createV4 : createV2, sendWith = isV4 ? sendV4 : sendV2;
			let model = null;
			const close = () => {
				if (!model) return;
				takeMessages(model);
				model.destroy();
				model = null;
			};
			return {
				close,
				/** All of them are done, or none. failure: they did not get as far as the service */
				async send(requests, currentHeaders) {
					model ??= await create({ serviceUrl, headers });
					model[isV4 ? "changeHttpHeaders" : "setHeaders"](currentHeaders);
					const result = await sendWith(model, requests);
					if (result.error || result.failure) close();
					return result;
				}
			};
		},

		formatLiteral: (value, type, version) => (
			version === "4.0" ? V4Utils.formatLiteral(value, type) : V2Utils.formatValue(value, type))
	};
});
