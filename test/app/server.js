// The service with its sample data, OpenUI5, the app and the package's sources on one port.
//   POST /test/reset   the sample data again
import cov2ap from "@cap-js-community/odata-v2-adapter";
import cds from "@sap/cds";
import express from "express";
import { resources } from "@abnamo/openui5";
import { fileURLToPath } from "node:url";
import data from "./data.js";

const folder = (path) => fileURLToPath(new URL(path, import.meta.url));
cds.root = folder(".");
const port = process.env.PORT ?? 8766;
const { DELETE, INSERT, SELECT } = cds.ql;

const fill = async () => {
	const { Orders, Items, Products, Parts } = cds.entities("DraftService");
	for (const drafts of [...[Orders, Items, Products, Parts].map((e) => e.drafts), "DRAFT.DraftAdministrativeData"]) await cds.run(DELETE.from(drafts));
	for (const [entity, rows] of Object.entries(data)) {
		await cds.run(DELETE.from(entity));
		await cds.run(INSERT.into(entity).entries(rows));
	}
};

cds.on("bootstrap", (app) => {
	app.post("/test/reset", async (_, response) => {
		await fill();
		response.sendStatus(204);
	});
	// the same services as OData V2, under /odata/v2/. At once: "listening" comes only from the command line
	app.use(cov2ap({ target: `http://localhost:${port}`, registerOnListening: false }));
	app.use("/resources", express.static(folder("../../ui5/src")), express.static(resources));
	app.use("/src", express.static(folder("../../src")));
	app.use("/app", express.static(folder("app/webapp")));
});
cds.on("served", async () => {
	await fill();
	// the server gives a customer its number
	const service = await cds.connect.to("OrderService");
	service.prepend(() => service.before("CREATE", "Customers", async ({ data: customer }) => {
		const { last } = await SELECT.one.from("shop.Customers").columns("max(ID) as last");
		customer.ID ??= last + 1;
	}));
});

await cds.server({ port, in_memory: true });
