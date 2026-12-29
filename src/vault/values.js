// Comparing OData values as their Edm types want it. Decimals and 64-bit numbers are strings in the
// JSON (IEEE754Compatible) and compare exactly, without going through a floating point number.

const NUMBERS = /^Edm\.(?:Decimal|Int16|Int32|Int64|Byte|SByte)$/;
const FLOATS = /^Edm\.(?:Double|Single)$/;
const PLAIN = /^([+-]?)(\d+)(?:\.(\d+))?$/;

/** -1, 0 or 1 for two decimal numbers in text or number form */
function compareDecimals(a, b) {
	const x = PLAIN.exec(String(a)), y = PLAIN.exec(String(b));
	if (!x || !y) return Math.sign(Number(a) - Number(b)); // 1e10 and the like
	const scale = Math.max(x[3]?.length ?? 0, y[3]?.length ?? 0);
	const [m, n] = [x, y].map(([, sign, whole, part = ""]) => BigInt(`${sign === "-" ? "-" : ""}${whole}${part.padEnd(scale, "0")}`));
	return m < n ? -1 : m > n ? 1 : 0;
}

const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** A point in time as [milliseconds, rest of the fraction], so microseconds count too */
function instant(text) {
	const fraction = /\.(\d+)/.exec(text)?.[1] ?? "";
	return [Date.parse(text.replace(/(\.\d{3})\d+/, "$1")), fraction.slice(3).padEnd(9, "0")];
}

/** A time of day with seconds: 10:30 and 10:30:00 are the same */
const time = (text) => {
	const [clock, fraction = ""] = text.split(".");
	return `${clock.length === 5 ? `${clock}:00` : clock}.${fraction.padEnd(12, "0")}`;
};

/**
 * @param {any} a  not null
 * @param {any} b  not null
 * @param {string} [type]  the Edm type
 * @returns {number}  -1, 0 or 1
 */
export function compare(a, b, type) {
	if (FLOATS.test(type ?? "")) return Math.sign(Number(a) - Number(b));
	if (NUMBERS.test(type ?? "") || (typeof a === "number" && typeof b === "number")) return compareDecimals(a, b);
	if (type === "Edm.DateTimeOffset") {
		const [x, y] = [instant(a), instant(b)];
		return order(x[0], y[0]) || order(x[1], y[1]);
	}
	if (type === "Edm.TimeOfDay") return order(time(a), time(b));
	if (type === "Edm.Guid") return order(a.toLowerCase(), b.toLowerCase());
	if (typeof a === "boolean" || typeof b === "boolean") return Number(a) - Number(b);
	return order(String(a), String(b));
}

/** The order of a sorted list: like compare, and null comes first. Text by its characters' codes, as databases do. */
export function compareForSort(a, b, type) {
	if (a == null || b == null) return Number(b == null) - Number(a == null) || 0;
	return compare(a, b, type);
}
