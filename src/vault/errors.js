// What the local engine cannot answer becomes an OData error, never a wrong result.

export class ODataError extends Error {
	/**
	 * @param {number} status  the HTTP status of the answer
	 * @param {string} message
	 */
	constructor(status, message) {
		super(message);
		this.name = "ODataError";
		this.status = status;
	}
}

export const unsupported = (what) => new ODataError(501, `Not possible with offline data: ${what}`);
/** Data that was never fetched, so nobody knows here whether it exists */
export const notStored = (what) => new ODataError(504, `Not in the offline data: ${what}`);
