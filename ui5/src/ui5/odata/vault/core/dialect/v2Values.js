sap.ui.define(["../errors"], (Errors) => {
	"use strict";

	const { ODataError } = Errors;

	/** V2's types that V4 names otherwise */
	const TYPES = { "Edm.DateTime": "Edm.DateTimeOffset", "Edm.Time": "Edm.TimeOfDay" };
	const DATE = /^\/Date\((-?\d+)(?:[+-]\d+)?\)\/$/;
	const DURATION = /^-?P(?:\d+D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)(\.\d+)?S)?$/;

	const two = (n = "0") => n.padStart(2, "0");

	/** A time as text: V2's datetime has no zone and means UTC here */
	const instant = (text) => new Date(/(?:Z|[+-]\d\d:\d\d)$/i.test(text) ? text : `${text}Z`).toISOString();

	function timeOfDay(text) {
		const m = DURATION.exec(text);
		if (!m) throw new ODataError(400, `"${text}" is no time`);
		return `${two(m[1])}:${two(m[2])}:${two(m[3])}${m[4] ?? ""}`;
	}
	function duration(text) {
		const [hours, minutes, seconds = "00"] = text.split(":");
		return `PT${hours}H${minutes}M${seconds}S`;
	}

	/** A value of the JSON as it is stored */
	function toInner(value, type) {
		if (typeof value !== "string") return value;
		if (type === "Edm.DateTime" || type === "Edm.DateTimeOffset") {
			const date = DATE.exec(value);
			return date ? new Date(Number(date[1])).toISOString() : instant(value);
		}
		return type === "Edm.Time" ? timeOfDay(value) : value;
	}

	/** A stored value as the JSON has it */
	function toWire(value, type) {
		if (value === null || value === undefined) return null;
		if (type === "Edm.DateTime") return `/Date(${Date.parse(value)})/`;
		if (type === "Edm.DateTimeOffset") return `/Date(${Date.parse(value)}+0000)/`;
		return type === "Edm.Time" ? duration(value) : value;
	}

	return { TYPES, instant, timeOfDay, duration, toInner, toWire };
});
