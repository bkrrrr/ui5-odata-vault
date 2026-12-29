// What happens without a call: loading what the app declares, and sending changes once the server is back.
import { expect, test } from "@playwright/test";
import { memoryStore } from "../../../src/vault/index.js";
import { ROOT, openVault } from "../vault.js";

const FIRST = "Orders(00000001-0000-4000-8000-000000000001)";
const keep = [{ set: "Orders", filter: "number lt 1010" }];

/** A vault that works by itself, in a window that says when the network is back */
async function open(baseURL, options) {
	const events = new EventTarget();
	const all = await openVault({ baseURL, automatic: true, keep, ...options, prepare: (scope) => {
		for (const name of ["addEventListener", "removeEventListener"]) scope[name] = events[name].bind(events);
		options?.prepare?.(scope);
	} });
	const network = (there) => {
		all.scope.navigator.onLine = there;
		events.dispatchEvent(new Event(there ? "online" : "offline"));
	};
	return { ...all, network, rows: () => all.vault.state.sets.map((s) => [s.name, s.rows]) };
}

/** Its turn comes after anything an event could have started */
const queued = (vault) => expect(vault.resolve("none", "mine")).rejects.toThrow("there is no change");

test.beforeEach(async ({ request }) => {
	expect((await request.post("/test/reset")).status()).toBe(204);
});

test("what is declared is loaded; a person's choice narrows it and survives a restart", async ({ baseURL }) => {
	const entries = new Map();
	const first = await open(baseURL, { store: memoryStore(entries) });
	expect(first.vault.state.sets).toMatchObject([{ name: "Orders", rows: 0, fetchedAt: null }]);
	await expect.poll(first.rows).toEqual([["Orders", 10]]);
	await first.vault.fetch("Orders", { filter: "number gt 1006" });
	expect(first.rows()).toEqual([["Orders", 3]]);
	await first.vault.stop();
	const second = await open(baseURL, { store: memoryStore(entries) });
	await second.vault.update();
	expect(second.vault.state.sets).toMatchObject([{ rows: 3, filter: "(number lt 1010) and (number gt 1006)" }]);
	await second.vault.stop();
	// a new version of the app wants something else
	const third = await open(baseURL, { store: memoryStore(entries), keep: [{ set: "Orders", filter: "number lt 1005" }] });
	await expect.poll(third.rows).toEqual([["Orders", 5]]);
	await third.vault.stop();
});

test("started without a network: loaded once it is there", async ({ baseURL }) => {
	const { vault, network, rows } = await open(baseURL, { prepare: (scope) => { scope.navigator.onLine = false; } });
	expect(rows()).toEqual([["Orders", 0]]);
	network(true);
	await expect.poll(rows).toEqual([["Orders", 10]]);
	expect(vault.state.problem).toBe(null);
	await vault.stop();
});

test("changes are sent once online; what the server refuses is not sent again and again", async ({ baseURL }) => {
	const { vault, scope, send, network, rows } = await open(baseURL);
	await expect.poll(rows).toEqual([["Orders", 10]]);
	network(false);
	await send("PATCH", FIRST, { title: "mine" });
	const { version } = vault.state;
	const url = `${baseURL}${ROOT}${FIRST}`, { headers } = await fetch(url);
	await fetch(url, { method: "PATCH", body: JSON.stringify({ title: "theirs" }),
		headers: { "Content-Type": "application/json", "If-Match": headers.get("etag") } });
	network(true);
	await expect.poll(() => vault.state.conflicts).toBe(1);
	await expect.poll(() => vault.state.busy).toBe(false);
	const sent = scope.sent.length;
	network(true);
	await queued(vault);
	expect(scope.sent).toHaveLength(sent);
	await vault.resolve(vault.state.changes[0].id, "mine");
	await expect.poll(() => vault.state.pending).toBe(0);
	expect((await (await fetch(url)).json()).title).toBe("mine");
	expect(vault.state.version).toBeGreaterThan(version);
	await vault.stop();
});

test("mode local loads by itself, but changes wait for a sync", async ({ baseURL }) => {
	const { vault, send, network, rows } = await open(baseURL, { mode: "local" });
	await expect.poll(rows).toEqual([["Orders", 10]]);
	await send("PATCH", FIRST, { title: "mine" });
	network(true);
	await queued(vault);
	expect(vault.state.pending).toBe(1);
	expect(await vault.sync()).toEqual({ sent: 1, open: 0 });
	await vault.stop();
});
