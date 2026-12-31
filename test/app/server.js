// The service with its sample data, OpenUI5 and the app as UI5 Tooling built it (npm run build), on one port.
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
	if (process.env.NODE_V8_COVERAGE) {
		// the library's files as they are written, one by one: that is what the coverage is about
		app.get("/resources/ui5/odata/vault/library-preload.js", (_, response) => response.sendStatus(404));
		app.use("/resources", express.static(folder("../../ui5/src")));
	}
	app.use("/resources", express.static(folder("app/dist/resources")), express.static(resources));
	app.use("/app", express.static(folder("app/dist")));
});
cds.on("served", async () => {
	await fill();
	// the server gives a customer its number
	const service = await cds.connect.to("OrderService");
	service.prepend(() => service.before("CREATE", "Customers", async ({ data: customer }) => {
		const { last } = await SELECT.one.from("shop.Customers").columns("max(ID) as last");
		customer.ID ??= last + 1;
	}));
	const stock = await cds.connect.to("StockService");
	stock.prepend(() => stock.before("CREATE", "Stock", ({ data: part }) => {
		part.product ??= "Part 'new'";
	}));
});

await cds.server({ port, in_memory: true });
