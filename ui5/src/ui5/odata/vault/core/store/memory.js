// A store keeps text values by key. Three functions, so SQLite, IndexedDB and tests can all be one:
//   all()                  every [key, value]
//   write(puts, deletes)   all of it or nothing: [key, value][] and key[]
//   close()
// One that several windows share at the same time has three more, see indexeddb.js.
sap.ui.define([], () => {
	"use strict";

	/**
	 * @typedef {object} Store
	 * @property {() => Promise<[string, any][]>} all
	 * @property {(puts: [string, any][], deletes: string[]) => Promise<void>} write
	 * @property {() => void} close
	 * @property {<T>(work: () => Promise<T>) => Promise<T>} [exclusive]  runs it while no other window works on the store
	 * @property {() => Promise<boolean>} [isStale]  whether another window wrote since the last all() or write()
	 * @property {(listener: () => void) => void} [onWrite]  calls back when another window wrote
	 */

	/** Keeps nothing after a reload: for tests. @returns {Store} */
	function memoryStore(entries = new Map()) {
		return {
			all: async () => [...entries],
			write: async (puts, deletes) => {
				for (const key of deletes) entries.delete(key);
				for (const [key, value] of puts) entries.set(key, structuredClone(value));
			},
			close: () => {}
		};
	}

	return memoryStore;
});
