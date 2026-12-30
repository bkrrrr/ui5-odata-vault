// OData $batch, V2 and V4: the requests of a batch and their responses, as pairs. Fiori elements
// and smart controls read almost everything through $batch, so this is how recorded data is seen.
// Multipart (V2, V4; change sets nested inside) and V4's JSON batch.

import { httpMessage, parseMultipart } from "./shared.js";

/**
 * @typedef {{ method: string, url: string, body: string | null, status: number, response: string | null }} Exchange
 */

/** The requests (or responses) of a multipart batch, change sets flattened, each marked with its change set. */
function flatten(parts, changeset = null, out = []) {
	parts.forEach((part, i) => {
		if (part.parts) flatten(part.parts, `${changeset ?? ""}${i}`, out);
		else out.push({ ...httpMessage(part.body), changeset });
	});
	return out;
}

/**
 * The exchanges of one $batch: each request with its response. A change set that failed as a whole
 * answers once: its requests get that one response.
 * @param {{ contentType: string, body: string }} request
 * @param {{ contentType: string, body: string }} response
 * @returns {Exchange[]}
 */
export function pairBatch(request, response) {
	if (/^application\/json/i.test(request.contentType ?? "")) return pairJsonBatch(request.body, response.body);
	const requests = flatten(parseMultipart(request.contentType, request.body));
	const responses = flatten(parseMultipart(response.contentType, response.body));
	const exchanges = [];
	let r = 0;
	for (let q = 0; q < requests.length; q++) {
		const req = requests[q];
		const res = responses[r++];
		// a change set answered once (it failed): every request of it gets that response
		const sameSet = req.changeset === null ? 1 : requests.filter((x) => x.changeset === req.changeset).length;
		const answers = res?.changeset == null ? 1 : responses.filter((x) => x.changeset === res.changeset).length;
		if (sameSet > 1 && answers === 1) {
			for (let k = 0; k < sameSet; k++) exchanges.push(toExchange(requests[q + k], res));
			q += sameSet - 1;
		} else {
			exchanges.push(toExchange(req, res));
		}
	}
	return exchanges;
}

function toExchange(req, res) {
	const [method, url] = req.first.split(/\s+/);
	return { method, url, body: req.body, status: Number(res?.first.split(/\s+/)[1] ?? 0), response: res?.body ?? null };
}

function textOf(body) {
	if (body == null) return null;
	return typeof body === "string" ? body : JSON.stringify(body);
}

/** V4 JSON batch: { requests: [{ id, method, url, body }] } and { responses: [{ id, status, body }] }. */
function pairJsonBatch(requestText, responseText) {
	let requests, responses;
	try {
		requests = JSON.parse(requestText).requests ?? [];
		responses = JSON.parse(responseText).responses ?? [];
	} catch {
		return [];
	}
	const byId = new Map(responses.map((r) => [String(r.id), r]));
	return requests.map((q, i) => {
		const r = byId.get(String(q.id)) ?? responses[i];
		return {
			method: q.method, url: q.url, body: textOf(q.body),
			status: Number(r?.status ?? 0),
			response: textOf(r?.body)
		};
	});
}
