// The parts of a $batch. The recorder uses this file too (src/record/shared.js): no dependencies here.
sap.ui.define([], () => {
	"use strict";

	const boundaryOf = (contentType) => /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType ?? "")?.slice(1).find(Boolean);

	/** Splits "head\r\n\r\nbody" into the header lines and the body. */
	function headAndBody(text) {
		const m = /\r?\n\r?\n/.exec(text);
		return m ? [text.slice(0, m.index), text.slice(m.index + m[0].length)] : [text, ""];
	}

	function headersOf(lines) {
		const headers = {};
		for (const line of lines.split(/\r?\n/)) {
			const colon = line.indexOf(":");
			if (colon > 0) headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
		}
		return headers;
	}

	/**
	 * The parts of a multipart body, each with its headers and body; change sets keep their own parts.
	 * @returns {{ headers: Record<string, string>, body: string, parts?: any[] }[]}
	 */
	function parseMultipart(contentType, text) {
		const boundary = boundaryOf(contentType);
		if (!boundary || text == null) return [];
		const delimiter = `--${boundary}`;
		const parts = [];
		const chunks = text.split(delimiter).slice(1); // before the first delimiter: the preamble
		for (const chunk of chunks) {
			if (chunk.startsWith("--")) break; // the closing delimiter
			const [head, body] = headAndBody(chunk.replace(/^\r?\n/, ""));
			const headers = headersOf(head);
			const part = { headers, body: body.replace(/\r?\n$/, "") };
			if (/^multipart\/mixed/i.test(headers["content-type"] ?? "")) part.parts = parseMultipart(headers["content-type"], part.body);
			parts.push(part);
		}
		return parts;
	}

	/** An application/http part: "GET Set HTTP/1.1" or "HTTP/1.1 200 OK", its headers and body. */
	function httpMessage(text) {
		const [head, body] = headAndBody(text.replace(/^\s+/, ""));
		const [first, ...rest] = head.split(/\r?\n/);
		return { first, headers: headersOf(rest.join("\n")), body: body.replace(/\s+$/, "") || null };
	}

	return { parseMultipart, httpMessage };
});
