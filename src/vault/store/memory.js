// A store keeps text values by key. Three functions, so SQLite, IndexedDB and tests can all be one:
//   all()                  every [key, value]
//   write(puts, deletes)   all of it or nothing: [key, value][] and key[]
//   close()

/**
 * @typedef {object} Store
 * @property {() => Promise<[string, any][]>} all
 * @property {(puts: [string, any][], deletes: string[]) => Promise<void>} write
 * @property {() => void} close
 */

/** Keeps nothing after a reload: for tests. @returns {Store} */
export function memoryStore(entries = new Map()) {
	return {
		all: async () => [...entries],
		write: async (puts, deletes) => {
			for (const key of deletes) entries.delete(key);
			for (const [key, value] of puts) entries.set(key, structuredClone(value));
		},
		close: () => {}
	};
}
