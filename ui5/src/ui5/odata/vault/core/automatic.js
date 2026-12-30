// What happens by itself: loading what the app wants to keep, and sending the changes once the server is back.
sap.ui.define([], () => {
	"use strict";

	/** While changes wait: how long until the next try if the server could not be reached, in milliseconds */
	const RETRY = 15_000;
	/** ... and if it can: changes that come together are sent together */
	const SOON = 500;

	/**
	 * @param {Vault} vault
	 * @param {object} options
	 * @param {any} options.scope  the window
	 * @param {boolean} options.sends  whether changes are sent too
	 * @returns {{ start: () => Promise<void>, stop: () => void }}
	 */
	function automatic(vault, { scope, sends }) {
		/** @type {ReturnType<typeof setTimeout> | null} */
		let timer = null;
		let running = false, stopped = false, missing = false;
		/** The changes after the last try: what the server did not take then is not sent again unasked */
		let tried = "";
		const changes = () => vault.state.changes.map(({ id, state }) => `${id} ${state}`).join();

		const run = async () => {
			timer = null;
			if (running || stopped || scope.navigator?.onLine === false) return;
			running = true;
			try {
				await (sends ? vault.sync() : vault.update());
				missing = false;
				tried = changes();
			} catch (error) {
				missing = true;
				if (error.status) tried = changes(); // the server answered: the same again would not help
			} finally {
				running = false;
				plan();
			}
		};
		const waiting = () => {
			const { pending, problem } = vault.state;
			return (sends && pending > 0 && changes() !== tried) || (missing && (problem?.status ?? 0) === 0);
		};
		const plan = () => {
			if (timer || running || stopped || scope.navigator?.onLine === false || !waiting()) return;
			timer = setTimeout(run, vault.state.online ? SOON : RETRY);
		};
		const online = () => {
			if (!waiting()) return;
			clearTimeout(timer ?? undefined);
			run();
		};
		const unsubscribe = vault.subscribe(plan);
		scope.addEventListener?.("online", online);
		return {
			start: () => {
				missing = true;
				return run();
			},
			stop: () => {
				stopped = true;
				clearTimeout(timer ?? undefined);
				unsubscribe();
				scope.removeEventListener?.("online", online);
			}
		};
	}

	return automatic;
});
