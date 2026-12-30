// Keys the device makes up until the server gives the real ones.
sap.ui.define([], () => {
	"use strict";

	/** Far from any number a server gives */
	const FIRST_NUMBER = -1_000_000_000;

	/** A key the device makes up until the server gives the real one @param {string} type  its Edm type */
	function temporaryKey(type, id) {
		if (type === "Edm.String") return `$new-${id}`;
		return type === "Edm.Int32" ? FIRST_NUMBER - id : String(FIRST_NUMBER - id);
	}

	const isTemporary = (value) => (typeof value === "string" && value.startsWith("$new-"))
		|| (value !== null && /^-?\d+$/.test(String(value)) && Number(value) <= FIRST_NUMBER);

	return { temporaryKey, isTemporary };
});
