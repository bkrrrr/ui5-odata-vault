export class ODataError extends Error {
	/**
	 * @param {number} status  the HTTP status of the answer
	 * @param {string} message
	 * @param {{ final?: boolean }} [options]  final: the server must not be asked instead
	 */
	constructor(status, message, { final = false } = {}) {
		super(message);
		this.name = "ODataError";
		this.status = status;
		this.final = final;
	}
}

export const unsupported = (what) => new ODataError(501, `Not possible with offline data: ${what}`);
/** Data that was never fetched, so nobody knows here whether it exists */
export const notStored = (what) => new ODataError(504, `Not in the offline data: ${what}`);
/** The device does not allow it, and the server cannot know why */
export const refused = (message) => new ODataError(409, message, { final: true });
