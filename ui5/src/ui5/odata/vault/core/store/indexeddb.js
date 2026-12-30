// The browser's IndexedDB as a store. Several windows of an app share it: one works on it at a time, and each
// finds out what the others wrote.
sap.ui.define([], () => {
	"use strict";

	const ENTRIES = "entries";
	/** Counts the writes, in the same transaction */
	const REVISION = "revision";

	const done = (request) => new Promise((resolve, reject) => {
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});

	/**
	 * @param {string} name  the database's name, one per app
	 * @returns {Promise<Store>}
	 */
	async function indexedDbStore(name) {
		const opening = indexedDB.open(name, 1);
		opening.onupgradeneeded = () => opening.result.createObjectStore(ENTRIES);
		const db = await done(opening);
		db.onversionchange = () => db.close(); // another page deletes or upgrades it
		const channel = new BroadcastChannel(`ui5-odata-vault:${name}`);
		let seen = 0, asked = false;
		return {
			async all() {
				const entries = db.transaction(ENTRIES).objectStore(ENTRIES);
				const [keys, values] = await Promise.all([done(entries.getAllKeys()), done(entries.getAll())]);
				const all = keys.map((key, i) => /** @type {[string, any]} */ ([String(key), values[i]]));
				seen = all.find(([key]) => key === REVISION)?.[1] ?? 0;
				return all.filter(([key]) => key !== REVISION);
			},
			async write(puts, deletes) {
				if (!asked) {
					asked = true; // that the browser does not clean it up; it decides itself, and nothing waits for it
					navigator.storage?.persist?.().catch(() => {});
				}
				let revision = 0;
				await /** @type {Promise<void>} */ (new Promise((resolve, reject) => {
					const transaction = db.transaction(ENTRIES, "readwrite", { durability: "strict" });
					transaction.oncomplete = () => resolve();
					transaction.onerror = transaction.onabort = () => reject(transaction.error);
					const entries = transaction.objectStore(ENTRIES);
					const last = entries.get(REVISION);
					last.onsuccess = () => {
						revision = (last.result ?? 0) + 1;
						entries.put(revision, REVISION);
					};
					for (const key of deletes) entries.delete(key);
					for (const [key, value] of puts) entries.put(value, key);
				}));
				seen = revision;
				channel.postMessage(revision);
			},
			// without locks (a page that is not served by https) the windows still learn of each other's writes
			exclusive: (work) => (navigator.locks ? navigator.locks.request(`ui5-odata-vault:${name}`, work) : work()),
			isStale: async () => (await done(db.transaction(ENTRIES).objectStore(ENTRIES).get(REVISION)) ?? 0) !== seen,
			onWrite(listener) {
				channel.onmessage = listener;
			},
			close() {
				channel.close();
				db.close();
			}
		};
	}

	return indexedDbStore;
});
