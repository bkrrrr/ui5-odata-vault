// $batch: its requests one by one, and their answers put together again.
sap.ui.define(["./multipart"], (Multipart) => {
	"use strict";

	const { httpMessage, parseMultipart } = Multipart;

	const TEXTS = { 200: "OK", 201: "Created", 204: "No Content", 400: "Bad Request", 404: "Not Found", 409: "Conflict",
		412: "Precondition Failed", 501: "Not Implemented", 504: "Gateway Timeout" };

	/**
	 * @typedef {object} PartRequest
	 * @property {string} method
	 * @property {string} url
	 * @property {Record<string, string>} headers
	 * @property {string | null} body
	 * @property {string} [id]  its Content-ID
	 */

	const READING = new Set(["GET", "HEAD"]);

	let batches = 0;

	/** @returns {PartRequest} */
	function toRequest(part) {
		const { first, headers, body } = httpMessage(part.body);
		const [method, url] = first.split(/\s+/);
		return { method, url, headers, body, id: part.headers["content-id"] };
	}

	/**
	 * The requests of a multipart batch; a change set is an array of its requests.
	 * @returns {(PartRequest | PartRequest[])[]}
	 */
	function batchRequests(contentType, body) {
		return parseMultipart(contentType, body).map((part) => (part.parts ? part.parts.map(toRequest) : toRequest(part)));
	}

	const isBatch = (url) => url.split("?")[0].endsWith("/$batch");

	/** Whether a request changes data @param {HttpRequest} request */
	function isChange({ method, url, headers, body }) {
		if (READING.has(method)) return false;
		return !isBatch(url) || batchRequests(headers["content-type"], body).flat().some((part) => !READING.has(part.method));
	}

	function answerPart(boundary, answer, id) {
		const linesOf = (headers) => Object.entries(headers).map(([name, value]) => `${name}: ${value}\r\n`).join("");
		const own = { "Content-Type": "application/http", "Content-Transfer-Encoding": "binary", ...id && { "Content-ID": id } };
		return `--${boundary}\r\n${linesOf(own)}\r\n`
			+ `HTTP/1.1 ${answer.status} ${TEXTS[answer.status] ?? ""}\r\n${linesOf(answer.headers)}\r\n${answer.body}\r\n`;
	}

	/**
	 * @param {(Answer | { id: string, answer: Answer }[])[]} answers
	 *   a change set that worked is an array; one that failed is a single answer
	 * @returns {Answer}
	 */
	function batchAnswer(answers) {
		const boundary = `vault_${Date.now().toString(36)}_${++batches}`;
		const parts = answers.map((a, i) => {
			if (!Array.isArray(a)) return answerPart(boundary, a);
			const inner = `${boundary}_${i}`;
			return `--${boundary}\r\nContent-Type: multipart/mixed;boundary=${inner}\r\n\r\n`
				+ `${a.map((one) => answerPart(inner, one.answer, one.id)).join("")}--${inner}--\r\n`;
		});
		return {
			status: 200,
			headers: { "OData-Version": "4.0", "Content-Type": `multipart/mixed;boundary=${boundary}` },
			body: `${parts.join("")}--${boundary}--\r\n`
		};
	}

	return { READING, isBatch, isChange, batchRequests, batchAnswer };
});
