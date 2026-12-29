// The browser's IndexedDB as a store. On iOS the system may delete it when the device runs low on
// storage, so it is for browsers and development: a packaged app should not rely on it.

const ENTRIES = "entries";

const done = (request) => new Promise((resolve, reject) => {
	request.onsuccess = () => resolve(request.result);
	request.onerror = () => reject(request.error);
});

/**
 * @param {string} name  the database's name, one per app
 * @returns {Promise<import("./memory.js").Store>}
 */
export async function indexedDbStore(name) {
	const opening = indexedDB.open(name, 1);
	opening.onupgradeneeded = () => opening.result.createObjectStore(ENTRIES);
	const db = await done(opening);
	db.onversionchange = () => db.close(); // another page deletes or upgrades it
	return {
		async all() {
			const entries = db.transaction(ENTRIES).objectStore(ENTRIES);
			const [keys, values] = await Promise.all([done(entries.getAllKeys()), done(entries.getAll())]);
			return keys.map((key, i) => [String(key), values[i]]);
		},
		write(puts, deletes) {
			return new Promise((resolve, reject) => {
				const transaction = db.transaction(ENTRIES, "readwrite", { durability: "strict" });
				transaction.oncomplete = () => resolve();
				transaction.onerror = transaction.onabort = () => reject(transaction.error);
				const entries = transaction.objectStore(ENTRIES);
				for (const key of deletes) entries.delete(key);
				for (const [key, value] of puts) entries.put(value, key);
			});
		},
		close: () => db.close()
	};
}
