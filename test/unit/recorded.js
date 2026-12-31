// Traffic made up for the recorder's tests.
import { readFileSync } from "node:fs";
import { DataCollector } from "../../src/record/collect.js";

/** The metadata of a service with one set */
export const SMALL = `<edmx:Edmx Version="4.0" xmlns:edmx="http://docs.oasis-open.org/odata/ns/edmx"><edmx:DataServices>
<Schema Namespace="s"><EntityContainer Name="C"><EntitySet Name="Orders" EntityType="s.Order"/></EntityContainer>
<EntityType Name="Order"><Key><PropertyRef Name="ID"/></Key><Property Name="ID" Type="Edm.Int32"/>
<Property Name="Status" Type="Edm.String"/><Property Name="Note" Type="Edm.String"/></EntityType></Schema>
</edmx:DataServices></edmx:Edmx>`;
/** A collector that knows this service, https://x.test/srv/ */
export const small = () => {
	const data = new DataCollector();
	data.service("https://x.test/srv/", { app: "my.app" });
	data.exchange({ method: "GET", url: "https://x.test/srv/$metadata", status: 200, response: SMALL });
	return data;
};
export const json = (value) => JSON.stringify(value);

/** http://app.test: these files, and the package's own source under /src/ and /ui5/ */
export const serve = (page, files) => page.route("http://app.test/**", async (route) => {
	const { pathname } = new URL(route.request().url());
	if (/^\/(?:src|ui5)\//.test(pathname)) {
		return route.fulfill({ contentType: "text/javascript", body: readFileSync(new URL(`../..${pathname}`, import.meta.url), "utf8") });
	}
	const file = files[pathname];
	return file ? route.fulfill({ contentType: file[0], body: file[1] }) : route.fulfill({ status: 404 });
});
