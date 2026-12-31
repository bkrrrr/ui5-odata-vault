// The app's requests answered from the stored data.
sap.ui.define([
	"./batch", "./engine", "./errors", "./overlay", "./headers", "./write"
], (Batch, Engine, Errors, Overlay, Headers, write) => {
	"use strict";

	const { READING, batchAnswer, batchRequests, isBatch } = Batch;
	const { answer, errorAnswer, read } = Engine;
	const { notStored, unsupported } = Errors;
	const { Work, overlay } = Overlay;
	const { METADATA_HEADERS } = Headers;

	/** Changes are kept if all of them could be made, or if they cannot go to the server instead (`isFinal`) */
	class LocalAnswer {
		/** Nothing in it needs the server */
		isComplete = true;
		#service;
		#isFinal;
		#view;

		/** @param {Service} service @param {boolean} isFinal */
		constructor(service, isFinal) {
			this.#service = service;
			this.#isFinal = isFinal;
			this.#view = service.view;
			this.changes = service.changes;
		}

		/** @param {HttpRequest} request @returns {HttpAnswer} */
		to({ method, url, headers, body }) {
			const { root, metadata } = this.#service;
			if (metadata && url.split("?")[0] === `${root}$metadata`) {
				return { status: 200, headers: METADATA_HEADERS, body: metadata };
			}
			// a security token (HEAD on the service): none needed here, and the next online request gets a new one
			if (method === "HEAD") return answer(200, null);
			if (isBatch(url)) return this.#batch(batchRequests(headers["content-type"], body));
			return this.#one({ method, url, headers, body });
		}

		#one(part) {
			if (READING.has(part.method)) return this.#read(part);
			const written = this.#writeAll([part]);
			return Array.isArray(written) ? written[0].answer : written;
		}

		#batch(parts) {
			const result = batchAnswer(parts.map((part) => (
				Array.isArray(part) ? this.#writeAll(part) : this.#one({ ...part, isInBatch: true }))));
			return this.#view?.dialect.batch(result) ?? result;
		}

		#failed(error) {
			if (!error.final) this.isComplete = false;
			const told = errorAnswer(error);
			return this.#view?.dialect.answer(told, { method: "GET", url: "" }) ?? told;
		}

		/** The engine's request for one of the app's */
		#inner(part) {
			const { root } = this.#service, { href } = new URL(part.url, root);
			if (!this.#view) throw notStored(root);
			if (!href.startsWith(root)) throw unsupported(part.url);
			return this.#view.dialect.request({ ...part, url: href.slice(root.length) });
		}

		#read(part) {
			try {
				const asked = this.#inner(part), found = read(this.#view, asked.url);
				if (typeof found.body === "string") return this.#view.dialect.answer(/** @type {Answer} */ (found), asked);
				if (part.isInBatch) throw unsupported(`"${asked.url}" in a $batch`);
				return found;
			} catch (error) {
				return this.#failed(error);
			}
		}

		/** All of them or none */
		#writeAll(parts) {
			const { data } = this.#service, changes = this.changes.copy(), group = changes.nextId;
			try {
				const answers = parts.map((part) => {
					const asked = this.#inner(part), done = write(new Work(data, changes, group), asked, this.#isFinal);
					return { id: part.id, answer: this.#view.dialect.answer(done, asked) };
				});
				this.#view = overlay(data, changes);
				this.changes = changes;
				return answers;
			} catch (error) {
				return this.#failed(error);
			}
		}
	}

	return LocalAnswer;
});
