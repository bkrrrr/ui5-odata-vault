// What else a recording meets: services that name things in their own way, and answers that are no rows.
import { expect, test } from "../counting/page.js";
import { ODataRecorder } from "../../src/record/ODataRecorder.js";
import { DataCollector } from "../../src/record/collect.js";
import { mockFiles, defaultMockPaths } from "../../src/record/files.js";
import { parseMetadata } from "../../src/record/metadata.js";
import { container, edmx, key, properties } from "./ownService.js";
import { SMALL, json, serve, small } from "./recorded.js";

const ROOT = "https://x.test/srv/";
const recorder = (metadata) => {
	const data = new DataCollector();
	data.service(ROOT);
	data.exchange({ method: "GET", url: `${ROOT}$metadata`, status: 200, response: metadata });
	return {
		data, result: () => data.result().services[0],
		see: (method, path, response, status = 200) => (
			data.exchange({ method, url: ROOT + path, status, response: typeof response === "string" ? response : json(response) }))
	};
};

const TRIPS = edmx("2.0", `
	<EntityType Name="Trip">${key("ID")}${properties({ ID: "Guid", Status: "String", Price: "Decimal", Seats: "Int64", Open: "Boolean",
		Nights: "Int32", Day: "DateTime" })}<NavigationProperty Name="Stops" Relationship="s.TripStops" FromRole="Trip" ToRole="Stop"/>
		<NavigationProperty Name="Lost" Relationship="s.None" FromRole="Trip" ToRole="Lost"/></EntityType>
	<EntityType Name="Stop">${key("No")}${properties({ No: "Int32" })}</EntityType>
	<Association Name="TripStops"><End Type="s.Trip" Multiplicity="1" Role="Trip"/><End Type="s.Stop" Multiplicity="*" Role="Stop"/></Association>
	${container({ Trips: "Trip", Stops: "Stop" }, `<FunctionImport Name="Close" EntitySet="Trips" ReturnType="s.Trip" m:HttpMethod="POST">
		<Parameter Name="ID" Type="Edm.Guid"/></FunctionImport><FunctionImport Name="Best" ReturnType="Collection(s.Trip)" m:HttpMethod="GET"/>
		<FunctionImport Name="Ping" m:HttpMethod="POST"/>`)}`);
const trip = (ID, more) => ({ __metadata: { type: "s.Trip" }, ID, ...more });

test("V2: a function's rows say what they are, nested ones go to their own set", () => {
	const { see, result } = recorder(TRIPS);
	see("GET", "Best", { d: { results: [trip("a", { Day: "/Date(1765411200000)/", Stops: { results: [{ No: 1 }] }, Lost: null })] } });
	see("GET", "Trips(guid'b')", { d: trip("b", { Stops: { __deferred: { uri: "x" } }, Lost: { results: [{ No: 9 }] } }) });
	see("GET", "Trips(guid'b')/Stops", { d: [{ No: 2 }] });
	see("GET", "Trips(guid'b')/Status", { d: { Status: "open" } });
	see("GET", "Unknown", { d: { results: [{ No: 3 }] } });
	expect(result().sets).toEqual({ Trips: [{ ID: "a", Day: "2025-12-11T00:00:00" }, { ID: "b" }], Stops: [{ No: 1 }, { No: 2 }] });
});

test("V2: what a filter fixes is kept as the service has it", () => {
	const { see, result } = recorder(TRIPS);
	const filter = "((Price eq 5.00m) and Seats eq 7L and (Open eq true and Nights eq 2)) and (Status eq 'a' or Status eq 'b')";
	see("GET", `Trips?$select=ID&$filter=${encodeURIComponent(filter)}`, { d: { results: [trip("a")] } });
	see("GET", `Trips?$select=ID&$filter=${encodeURIComponent("(Status eq 'x') and (Open eq false)")}`, { d: { results: [trip("b")] } });
	expect(result().sets.Trips).toEqual([
		{ ID: "a", Price: "5.00", Seats: "7", Open: true, Nights: 2 }, { ID: "b", Status: "x", Open: false }]);
});

test("V2: an action called several times: what it did each time is its effect", () => {
	const { see, result } = recorder(TRIPS);
	const [A, B] = ["a", "b"].map((x) => x.repeat(8)), all = (...rows) => see("GET", "Trips", { d: { results: rows } });
	all(trip(A, { Status: "open", Nights: 1 }), trip(B, { Status: "open", Nights: 1 }));
	see("POST", `Close?ID=guid'${A}'`, { d: trip(A, { Status: "closed", Nights: 5 }) });
	see("POST", `Close?ID=guid'${B}'`, { d: trip(B, { Status: "closed", Nights: 1 }) });
	see("POST", "Close", {}); // of what?
	see("POST", "Ping", {});
	expect(result().actions).toEqual([{ name: "Close", set: "Trips", bound: true, returns: true, keys: ["ID"],
		effects: { Status: "closed" }, calls: 2, seen: 2 }]);
	expect(result().sets.Trips[0]).toEqual({ ID: A, Status: "open", Nights: 1 });
});

test("V4: where rows belong is read from the answer's context, else from the address", () => {
	const { see, result } = recorder(edmx("4.0", `
		<EntityType Name="Base" Abstract="true">${key("ID")}${properties({ ID: "Int32" })}</EntityType>
		<EntityType Name="Order" BaseType="s.Base">${properties({ Mail: "String" })}
			<NavigationProperty Name="items" Type="Collection(s.Item)"/><NavigationProperty Name="odd" Type="s.Odd"/></EntityType>
		<EntityType Name="Item">${key("Order", "No")}${properties({ Order: "Int32", No: "Int32", Text: "String" })}</EntityType>
		<Action Name="send" IsBound="true"><Parameter Name="it" Type="s.Order"/><ReturnType Type="s.Order"/></Action>
		<Annotations Target="s.Order/Mail"><Annotation Term="com.sap.vocabularies.PersonalData.v1.IsPotentiallyPersonal"/></Annotations>
		<Annotations Target="s.Gone/Mail"><Annotation Term="com.sap.vocabularies.PersonalData.v1.IsPotentiallyPersonal"/></Annotations>
		${container({ Orders: "Order", Items: "Item", Odd: "Missing" })}`));
	see("GET", "Orders(1)", { "@odata.context": "$metadata#Orders/$entity", ID: 1, Mail: "a@b.test", odd: { ID: 1 }, items: [{ Order: 1, No: 1 }] });
	see("GET", "Orders(1)/x", { "@odata.context": "$metadata#Orders(1)/items", value: [{ Order: 1, No: 2 }] });
	see("GET", "Orders(1)/y", { "@odata.context": "$metadata#s.Order", value: [{ ID: 2 }] });
	see("GET", "Orders(1)/items", { "@odata.context": "$metadata#Edm.String", value: [{ Order: 1, No: 3 }, null] });
	see("GET", "Orders(1)/Mail", { value: "a@b.test" });
	see("GET", "Items?$select=Text", { value: [{ Text: "without its key" }] });
	see("PATCH", "Items(No=1,Order=1)", { Order: 1, No: 1, Text: "changed" });
	see("POST", "Orders(3)/s.send", { ID: 3 }); // never read before
	see("GET", "Orders/$count", "3");
	see("GET", "Orders", "<html>Sign in</html>");
	expect(result()).toMatchObject({
		sets: { Orders: [{ ID: 1, Mail: "a@b.test" }, { ID: 2 }],
			Items: [{ Order: 1, No: 1, Text: "changed" },
				{ Order: 1, No: 2 }, { Order: 1, No: 3 }] },
		personal: { Orders: ["Mail"] },
		afterChange: [{ set: "Items", key: "[1,1]", fields: ["Text"] }],
		actions: [{ name: "send", set: "Orders", returns: true, calls: 1, seen: 0 }]
	});
});

test("a $batch: refused parts, texts as they are, and bodies that are none", () => {
	const data = small();
	const batch = (type, body, response) => data.exchange({ method: "POST", url: `${ROOT}$batch`, status: 200,
		requestType: type, body, responseType: type, response });
	batch("application/json", json({ requests: [{ id: 1, method: "GET", url: `${ROOT}Orders` }, { id: 2, method: "GET", url: "Orders(9)" },
		{ id: 3, method: "GET", url: "https://y.test/Orders" }, { id: 4, method: "GET", url: "Orders" }] }),
	json({ responses: [{ id: 1, status: 200, body: json({ value: [{ ID: 1 }] }) },
		{ id: 2, status: 404, body: { error: {} } }] }));
	batch("application/json", "no JSON", "{}");
	batch("application/json", "{}", "{}");
	batch("multipart/mixed", "no boundary", "none");
	batch(null, null, "none");
	batch("multipart/mixed;boundary=\"a b\"", "--a b\r\nContent-Type: application/http\r\n\r\nGET Orders HTTP/1.1\r\n\r\n--a b--", "--a b--");
	expect(data.result().services[0].sets).toEqual({ Orders: [{ ID: 1 }] });
});

test("two services, one below the other; annotation files are the app's that names them", () => {
	const data = new DataCollector(), source = (uri, annotations) => ({ uri, type: "OData", settings: { annotations } });
	data.manifest("https://x.test/app/manifest.json", { "sap.app": { id: "my.app", dataSources: {
		main: source("/srv/", ["words", "missing"]), more: source("/srv/more/"), words: { uri: "words.xml", type: "ODataAnnotation" } } } });
	data.manifest("https://x.test/other/manifest.json", {});
	data.manifest("https://x.test/other/manifest.json", null);
	const see = (url, response) => data.exchange({ method: "GET", url, status: 200, response });
	see("https://x.test/app/words.xml?v=1", "<words/>");
	for (const root of [ROOT, `${ROOT}more/`]) {
		see(`${root}$metadata`, SMALL);
		see(`${root}Orders`, json({ value: [{ ID: root.length }] }));
	}
	const { services } = data.result();
	expect(services.map((s) => [s.dataSource, s.sets.Orders])).toEqual([["main", [{ ID: 19 }]], ["more", [{ ID: 24 }]]]);
	expect(services[0].annotations).toEqual({ words: "<words/>" });
	expect(mockFiles(services[0], defaultMockPaths(services[0])).files["webapp/localService/main/words.xml"]).toBe("<words/>");
});

test("files: a service without a name, and files that hold no rows", () => {
	const data = small();
	data.exchange({ method: "GET", url: `${ROOT}Orders`, status: 200, response: json({ value: [{ ID: 1 }] }) });
	const [service] = data.result().services, paths = defaultMockPaths(service);
	expect(paths.dataPath).toBe("webapp/localService/srv/data");
	for (const content of ["not JSON", "{}"]) {
		const { files } = mockFiles(service, { ...paths, read: (path) => (path.endsWith("Orders.json") ? content : null) });
		expect(JSON.parse(files["webapp/localService/srv/data/Orders.json"])).toEqual([{ ID: 1 }]);
	}
	expect(mockFiles({ ...service, metadata: null }, paths).files).not.toHaveProperty(paths.metadataPath);
});

test("$metadata as XML allows it: other quotes, entities, elements that are not closed", () => {
	const { sets } = parseMetadata("<?xml version='1.0'?><!-- <EntitySet Name=\"No\"/> --><Edmx Version='4.0'><Schema Namespace='a&amp;b' Alias='self'>"
		+ "<EntityType Name='T'><Key><PropertyRef Name='&#x41;&#66;&other;'/></EntityType><EntityContainer><EntitySet Name='S' EntityType='self.T'/></EntityContainer></Schema></Edmx>");
	expect(sets.S).toMatchObject({ type: "a&b.T", keys: ["AB&other;"] });
	expect(parseMetadata("")).toEqual({ version: "2.0", sets: {}, setOfType: {}, actions: {} });
});

const MANIFEST = ["application/json", json({ "sap.app": { id: "my.app", dataSources: { main: { uri: "/srv/" } } } })];
const ROWS = ["application/json", json({ value: [{ ID: 1, Note: "a" }] })];

test("from Node: answers without a text, a manifest that is none, and no $metadata", async ({ page }) => {
	await serve(page, { "/app/index.html": ["text/html", "<p>app</p>"], "/app/manifest.json": MANIFEST, "/x/manifest.json": ["application/json", "oops"],
		"/srv/Orders": ROWS });
	await page.route("http://app.test/srv/Orders(1)", (route) => route.fulfill({ status: 204 }));
	const recording = new ODataRecorder(page);
	recording.start();
	await page.goto("http://app.test/app/index.html");
	await page.evaluate(async () => {
		for (const path of ["/app/manifest.json", "/x/manifest.json", "/srv/Orders"]) await (await fetch(path)).text();
		await fetch("/srv/Orders(1)", { method: "DELETE" });
	});
	page.request.get = async () => ({ ok: () => false });
	expect((await recording.result()).services).toMatchObject([{ metadata: null, sets: {} }]);
	page.request.get = async () => { throw new Error("offline"); };
	expect((await recording.stop()).services).toMatchObject([{ metadata: null, sets: {} }]);
});

test("in the browser: every way to ask, and what is no data", async ({ page }) => {
	await serve(page, {
		"/host.html": ["text/html", "<iframe id=\"f\" src=\"/app/index.html\"></iframe><iframe id=\"other\" src=\"http://other.test/\"></iframe>"],
		"/app/index.html": ["text/html", "<p>app</p>"], "/app/manifest.json": MANIFEST, "/x/manifest.json": ["application/json", "oops"],
		"/srv/Orders": ROWS, "/srv/$batch": ["application/json", json({ responses: [{ id: "1", status: 200, body: { value: [{ ID: 2 }] } }] })],
		"/srv/image": ["image/png", "png"]
	});
	await page.route("http://other.test/**", (route) => route.fulfill({ contentType: "text/html", body: "<p>other</p>" }));
	await page.route("http://app.test/srv/Orders(1)", (route) => route.fulfill({ status: 204 }));
	await page.goto("http://app.test/host.html");
	const [data, later, other] = await page.evaluate(async (batch) => {
		const { watchFrameData } = await import("/src/record/frame.js");
		const frame = (id) => /** @type {HTMLIFrameElement} */ (document.getElementById(id));
		const app = /** @type {any} */ (frame("f").contentWindow), early = new app.XMLHttpRequest();
		early.open("GET", "/srv/Orders");
		const watching = watchFrameData(frame("f")), elsewhere = watchFrameData(frame("other"));
		const ask = (xhr, body) => new Promise((done) => {
			xhr.addEventListener("loadend", done);
			xhr.send(body);
		}).then(() => new Promise((done) => { setTimeout(done); })); // after the watcher's own listener
		const request = (method, url, { type = "", header, body } = {}) => {
			const xhr = new app.XMLHttpRequest();
			xhr.open(method, url);
			xhr.responseType = type;
			if (header) xhr.setRequestHeader(...header);
			return ask(xhr, body);
		};
		early.setRequestHeader("X-Early", "1");
		await ask(early);
		await app.fetch("/app/manifest.json");
		await app.fetch("/x/manifest.json");
		await app.fetch("/none/manifest.json");
		await app.fetch("/srv/image");
		await app.fetch(new app.Request("/srv/Orders(1)", { method: "DELETE" }));
		await request("GET", "/srv/Orders", { type: "json" });
		await request("GET", "/srv/Orders", { type: "arraybuffer" });
		await request("GET", "/srv/image");
		await request("DELETE", "/srv/Orders(1)");
		await request("POST", "/srv/$batch", { header: ["Content-Type", "application/json"], body: batch });
		await request("POST", "/srv/$batch", { header: ["X-Other", "1"], body: new Blob(["x"]) });
		const result = await watching.finish();
		await app.fetch("/srv/Orders");
		return [result, watching.result(), elsewhere.stop()];
	}, json({ requests: [{ id: "1", method: "GET", url: "Orders" }] }));
	expect(data.services).toMatchObject([{ app: "my.app", metadata: null }]); // it was not there at the end either
	expect(later).toEqual(data);
	expect(other.services).toEqual([]);
});
