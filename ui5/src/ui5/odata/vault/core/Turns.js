// What reads and writes the stored data goes one after the other, also among several windows of the app.
sap.ui.define([], () => {
	"use strict";

	class Turns {
		#open;
		#refresh;
		#onChange;
		/** @type {Promise<void>} */
		#last = Promise.resolve();
		#busy = 0;
		/** Why the last work failed @type {VaultState["problem"]} */
		problem = null;

		/**
		 * @param {object} options
		 * @param {() => Promise<Store>} options.open  the store, once its data is read
		 * @param {() => Promise<void>} options.refresh  reads it again: another window has changed it
		 * @param {() => void} options.onChange  busy or the problem changed
		 */
		constructor({ open, refresh, onChange }) {
			this.#open = open;
			this.#refresh = refresh;
			this.#onChange = onChange;
		}

		get isBusy() {
			return this.#busy > 0;
		}

		/** Settled when nothing waits any more */
		get last() {
			return this.#last;
		}

		/**
		 * Does something in its turn, on what is stored then.
		 * @template T
		 * @param {() => Promise<T>} work
		 * @param {boolean} [isShown]  whether the state says that the vault is busy meanwhile
		 * @returns {Promise<T>}
		 */
		take(work, isShown = true) {
			const alone = async () => {
				const store = await this.#open();
				const current = async () => {
					if (await store.isStale?.()) await this.#refresh();
					return work();
				};
				return store.exclusive ? store.exclusive(current) : current();
			};
			const result = this.#last.then(isShown ? () => this.#showBusy(alone) : alone);
			this.#last = result.then(() => {}, () => {});
			return result;
		}

		async #showBusy(work) {
			this.#busy++;
			this.#onChange();
			try {
				const done = await work();
				this.problem = null;
				return done;
			} catch (error) {
				this.problem = { status: error.status ?? -1, message: error.message };
				throw error;
			} finally {
				this.#busy--;
				this.#onChange();
			}
		}
	}

	return Turns;
});
