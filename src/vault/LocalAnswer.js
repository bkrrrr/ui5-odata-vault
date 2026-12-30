// The app's requests answered from the stored data.

import { batchAnswer, batchRequests } from "./batch.js";
import { answer, errorAnswer, read } from "./engine.js";
import { notStored, unsupported } from "./errors.js";
import { Work, overlay } from "./overlay.js";
import { METADATA_HEADERS } from "./Remote.js";
import { write } from "./write.js";

const READING = new Set(["GET", "HEAD"]);

/** @typedef {import("./engine.js").Answer} Answer */

const isBatch = (url) => url.split("?")[0].endsWith("/$batch");

/** Whether a request changes data @param {import("./http.js").HttpRequest} request */
export function isChange({ method, url, headers, body }) {
	if (READING.has(method)) return false;
	return !isBatch(url) || batchRequests(headers["content-type"], body).flat().some((part) => !READING.has(part.method));
}

/** Changes are kept if all of them could be made, or if they cannot go to the server instead (`isFinal`) */
export class LocalAnswer {
	/** Nothing in it needs the server */
	isComplete = true;
	#service;
	#isFinal;
	#view;

	/** @param {import("./Service.js").Service} service @param {boolean} isFinal */
	constructor(service, isFinal) {
		this.#service = service;
		this.#isFinal = isFinal;
		this.#view = service.view;
		this.changes = service.changes;
	}

	/** @param {import("./http.js").HttpRequest} request @returns {import("./http.js").HttpAnswer} */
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
		return this.#view.dialect.request({ ...part, url: href.startsWith(root) ? href.slice(root.length) : part.url });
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
