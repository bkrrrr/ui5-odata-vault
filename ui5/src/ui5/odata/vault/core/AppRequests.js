// The app's requests: which the server answers, and which are answered from the stored data.
sap.ui.define(["./batch", "./LocalAnswer", "./media"], (Batch, LocalAnswer, Media) => {
	"use strict";

	const { isChange } = Batch;
	const { bodyOf } = Media;

	/** Whether a request names a key that was made on the device and has another one on the server now */
	function usesOldKey(data, { url, body }) {
		if (!data?.aliases.size) return false;
		const text = `${url} ${typeof body === "string" ? body : ""}`;
		return [...data.aliases].some(([old, now]) => {
			const next = JSON.parse(now), values = JSON.parse(old.slice(old.indexOf("|") + 1));
			const isUsed = (value) => text.includes(String(value)) || text.includes(encodeURIComponent(value));
			return values.some((value, i) => value !== next[i] && isUsed(value));
		});
	}

	class AppRequests {
		#remote;
		#turns;
		#isLocal;
		#keep;
		#reload;
		#onReached;
		/** Services whose data is old and about to be loaded again @type {Set<Service>} */
		#stale = new Set();

		/**
		 * @param {object} options
		 * @param {Remote} options.remote
		 * @param {Turns} options.turns
		 * @param {boolean} options.isLocal  the stored data comes first, also if the server can be reached
		 * @param {(service: Service, changes: Changes) => Promise<void>} options.keep
		 * @param {(service: Service) => Promise<void>} options.reload
		 * @param {(isReached: boolean) => void} options.onReached
		 */
		constructor({ remote, turns, isLocal, keep, reload, onReached }) {
			this.#remote = remote;
			this.#turns = turns;
			this.#isLocal = isLocal;
			this.#keep = keep;
			this.#reload = reload;
			this.#onReached = onReached;
		}

		/** @param {Service} service @param {Parameters<Handler>[0]} request @param {Parameters<Handler>[1]} network */
		async answer(service, request, network) {
			const type = request.body instanceof Blob && request.body.type;
			const headers = { ...type && { "content-type": type }, ...request.headers };
			const asked = { ...request, headers, body: await bodyOf(request) };
			const send = async () => {
				const result = await network();
				this.#onReached(!!result);
				return result;
			};
			return isChange(asked) ? this.#change(service, asked, send) : this.#read(service, asked, send);
		}

		async #read(service, request, send) {
			const local = this.#isLocalFirst(service, request) ? await this.#fromStored(service, request) : null;
			if (local?.isComplete) return local.answer;
			const result = navigator.onLine ? await send() : null;
			return result ?? (await this.#fromStored(service, request)).answer;
		}

		async #change(service, request, send) {
			const queue = (isFinal) => this.#turns.take(() => this.#fromStored(service, request, isFinal), false);
			const local = this.#isLocalFirst(service, request) ? await queue(false) : null;
			if (local?.isComplete) return local.answer;
			// asked first: a change that gets lost on the way may have arrived, so it could not be queued then
			if (!navigator.onLine || !await this.#remote.isThere(service)) return (await queue(true)).answer;
			const result = await send();
			if (result) this.#refresh(service);
			return result;
		}

		/** Whether the stored data comes before the server: it knows something the server does not */
		#isLocalFirst({ changes, data }, request) {
			return this.#isLocal || changes.list.length > 0 || usesOldKey(data, request);
		}

		/** What is stored is old after a change on the server: loads it again, once for changes that come together */
		#refresh(service) {
			if (!service.definitions.size || this.#stale.has(service)) return;
			this.#stale.add(service);
			this.#turns.take(() => {
				this.#stale.delete(service);
				return this.#reload(service);
			}).catch(() => {}); // stays old: the next update or a conflict shows it
		}

		/** @param {boolean} [isFinal]  the server cannot be asked instead */
		async #fromStored(service, request, isFinal = true) {
			const local = new LocalAnswer(service, isFinal), answer = local.to(request), { isComplete, changes } = local;
			if (changes !== service.changes && (isComplete || isFinal)) await this.#keep(service, changes);
			return { answer, isComplete };
		}
	}

	return AppRequests;
});
