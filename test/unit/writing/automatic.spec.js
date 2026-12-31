// What happens without a call: loading what the app declares, and sending changes once the server is back.
import { expect, test } from "../../counting/page.js";
import { openVault } from "../vault.js";

const FIRST = "Orders(00000001-0000-4000-8000-000000000001)";
const keep = [{ set: "Orders", filter: "number lt 1010" }];

/** A vault that works by itself */
async function open(page, options) {
	const all = await openVault(page, { automatic: true, keep, ...options });
	return { ...all, rows: async () => (await all.vault.state()).sets.map((s) => [s.name, s.rows]) };
}

/** Its turn comes after anything an event could have started */
const queued = (vault) => expect(vault.resolve("none", "mine")).rejects.toThrow("there is no change");

test.beforeEach(async ({ request }) => {
	expect((await request.post("/test/reset")).status()).toBe(204);
});

test("what is declared is loaded; a person's choice narrows it and survives a restart", async ({ page }) => {
	const first = await open(page);
	expect((await first.vault.state()).sets).toMatchObject([{ name: "Orders", rows: 0, fetchedAt: null }]);
	await expect.poll(first.rows).toEqual([["Orders", 10]]);
	await first.vault.fetch("Orders", { filter: "number gt 1006" });
	expect(await first.rows()).toEqual([["Orders", 3]]);
	await first.vault.stop();
	const second = await open(page);
	await second.vault.update();
	expect((await second.vault.state()).sets).toMatchObject([{ rows: 3, filter: "(number lt 1010) and (number gt 1006)" }]);
	await second.vault.stop();
	// a new version of the app wants something else
	const third = await open(page, { keep: [{ set: "Orders", filter: "number lt 1005" }] });
	await expect.poll(third.rows).toEqual([["Orders", 5]]);
	await third.vault.stop();
});

test("started without a network: loaded once it is there", async ({ page }) => {
	const { vault, online, rows } = await open(page, { isOnline: false });
	expect(await rows()).toEqual([["Orders", 0]]);
	await online(true);
	await expect.poll(rows).toEqual([["Orders", 10]]);
	expect((await vault.state()).problem).toBe(null);
	await vault.stop();
});

test("changes are sent once online; what the server refuses is not sent again and again", async ({ page }) => {
	const { vault, sent, send, other, online, rows } = await open(page);
	await expect.poll(rows).toEqual([["Orders", 10]]);
	await online(false);
	await send("PATCH", FIRST, { title: "mine" });
	const { version } = (await vault.state());
	await other.send("PATCH", FIRST, { title: "theirs" });
	await online(true);
	await expect.poll(async () => (await vault.state()).conflicts).toBe(1);
	await expect.poll(async () => (await vault.state()).busy).toBe(false);
	const { length } = sent;
	await online(true);
	await queued(vault);
	expect(sent).toHaveLength(length);
	await vault.resolve((await vault.state()).changes[0].id, "mine");
	await expect.poll(async () => (await vault.state()).pending).toBe(0);
	expect((await other.get(FIRST)).body.title).toBe("mine");
	expect((await vault.state()).version).toBeGreaterThan(version);
	await vault.stop();
});

test("mode local loads by itself, but changes wait for a sync", async ({ page }) => {
	const { vault, send, online, rows } = await open(page, { mode: "local" });
	await expect.poll(rows).toEqual([["Orders", 10]]);
	await send("PATCH", FIRST, { title: "mine" });
	await online(true);
	await queued(vault);
	expect((await vault.state()).pending).toBe(1);
	expect(await vault.sync()).toEqual({ sent: 1, open: 0 });
	await vault.stop();
});

test("the service is closed: not asked again until there is something new to send", async ({ page }) => {
	const { vault, network, send, online, rows } = await open(page);
	await expect.poll(rows).toEqual([["Orders", 10]]);
	const state = async (name) => (await vault.state())[name];
	await online(false);
	await send("DELETE", FIRST);
	const mend = await network(({ method }, pass) => (method === "POST" ? { status: 503, body: "" } : pass()));
	await online(true);
	await expect.poll(() => state("problem")).toMatchObject({ status: 503 });
	await mend();
	await online(true);
	await queued(vault);
	expect(await state("pending")).toBe(1);
	await send("PATCH", FIRST.replace(/1\)$/, "2)"), { title: "new" });
	await expect.poll(() => state("pending")).toBe(0);
	await vault.stop();
});
