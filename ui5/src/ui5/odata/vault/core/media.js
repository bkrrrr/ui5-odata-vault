// Images and other files (Edm.Stream). A row only names them; each is loaded with a request of its own and kept next
// to its row.
sap.ui.define(["./errors", "./options"], (Errors, Options) => {
	"use strict";

	const { ODataError, unsupported } = Errors;
	const { parseExpand } = Options;

	/** So many are loaded at the same time */
	const PARALLEL = 6;

	/**
	 * @typedef {{ type: string, data: string }} Medium  its content type, and its bytes in base64
	 *
	 * @typedef {object} StoredMedia  what is kept of a row's files
	 * @property {string | undefined} etag  the row's, when they were loaded
	 * @property {Record<string, Medium | null>} fields  null: the server has none
	 */

	/** @param {Uint8Array} bytes */
	function toBase64(bytes) {
		let text = "";
		for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
		return btoa(text);
	}

	/**
	 * A request's body: what is no text as its bytes.
	 * @param {any} body
	 * @returns {Promise<string | null | Uint8Array>}
	 */
	async function bodyOf(body) {
		if (body == null || typeof body === "string") return body ?? null;
		if (ArrayBuffer.isView(body)) return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
		return new Uint8Array(await new Response(body).arrayBuffer());
	}

	/** @param {string} text */
	const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

	/**
	 * A link that works without the server. Not "blob:", UI5 cuts the page's origin out of those.
	 * @param {Medium} medium
	 */
	const linkOf = ({ type, data }) => `data:${type.replace(/\s/g, "")};base64,${data}`;

	/** Whether an $expand has a path of navigations @param {string | undefined} text @param {string[]} path */
	const isExpanded = (text, path) => !path.length
		|| parseExpand(text).some((item) => item.name === path[0] && isExpanded(item.options.$expand, path.slice(1)));

	/** The fields of a set that hold images or files */
	const filesOf = ({ properties }) => Object.keys(properties).filter((f) => properties[f] === "Edm.Stream");

	/** A file for people: "image/png, 12 KB" @param {Medium} medium */
	const describe = ({ type, data }) => `${type.split(";")[0]}, ${Math.ceil(data.length * 0.75 / 1024)} KB`;

	/**
	 * Which files a fetch wants: "image", or "items/photo" of the rows in its $expand.
	 * @param {Data} data
	 * @param {{ set: string, expand?: string, media?: string[] }} definition
	 * @returns {{ set: string, field: string }[]}
	 */
	function mediaFields(data, { set, expand, media = [] }) {
		return media.map((text) => {
			const path = text.split("/"), field = path.pop() ?? "";
			if (data.meta.version !== "4.0") throw unsupported(`media of an OData V2 service (${set}/${text})`);
			if (!isExpanded(expand, path)) throw new ODataError(400, `media "${text}": ${path.join("/")} is not in the $expand`);
			const owner = data.target(set, path);
			if (data.info(owner).properties[field] !== "Edm.Stream") {
				throw new ODataError(400, `media "${text}": ${owner} has no image or file "${field}"`);
			}
			return { set: owner, field };
		});
	}

	/**
	 * Runs the work for each item, some at a time. The first error ends it.
	 * @template T
	 * @param {T[]} items
	 * @param {(item: T) => Promise<void>} work
	 */
	async function each(items, work) {
		const rest = items.values();
		await Promise.all(Array.from({ length: PARALLEL }, async () => {
			for (const item of rest) await work(item);
		}));
	}

	return { toBase64, bodyOf, fromBase64, linkOf, filesOf, describe, mediaFields, each };
});
