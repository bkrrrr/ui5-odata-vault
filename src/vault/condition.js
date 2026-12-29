// What a person fills in for one field → a $filter in the service's own version.

import { literal } from "./dialect/v2.js";

const pad = (n, length = 2) => String(n).padStart(length, "0");
const day = (date) => `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const nextDay = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);

/**
 * @param {{ name: string, type: string, version: string }} field  as Vault.fields returns it
 * @param {object} input
 * @param {string} [input.value]  a text that is contained, or "true" / "false"
 * @param {string | Date | null} [input.from]  a number, or the first day
 * @param {string | Date | null} [input.to]  a number, or the last day; only one day without it
 * @returns {string}  empty when nothing is filled in
 */
export function conditionFor({ name, type, version }, { value, from, to }) {
	const isV2 = version === "2.0";
	if (type === "Edm.String") {
		if (!value) return "";
		const text = `'${value.replace(/'/g, "''")}'`;
		return isV2 ? `substringof(${text},${name})` : `contains(${name},${text})`;
	}
	if (type === "Edm.Boolean") return value ? `${name} eq ${value}` : "";
	if (from instanceof Date) {
		const last = to instanceof Date ? to : from;
		if (type === "Edm.Date") return `${name} ge ${day(from)} and ${name} le ${day(last)}`;
		// a datetime has no zone: the day itself. A point in time: the day where the person is
		const at = (date) => (type === "Edm.DateTime" ? `datetime'${day(date)}T00:00:00'`
			: isV2 ? literal(date.toISOString(), type) : date.toISOString());
		return `${name} ge ${at(from)} and ${name} lt ${at(nextDay(last))}`;
	}
	const number = (n) => (isV2 ? literal(n, type) : n);
	return [from && `${name} ge ${number(from)}`, to && `${name} le ${number(to)}`].filter(Boolean).join(" and ");
}
