/** Orders(ID=...,...) for a stored key */
export function entityPath(data, set, key) {
	const { keys } = data.info(set);
	const parts = JSON.parse(key).map((value, i) => {
		const text = encodeURIComponent(data.dialect.literal(value, data.dialect.typeOf(set, keys[i])));
		return keys.length === 1 ? text : `${keys[i]}=${text}`;
	});
	return `${set}(${parts.join(",")})`;
}

export const filePath = (data, { set, key }, field) => `${entityPath(data, set, key)}/${field}`;
