/** A mock server file whose executeAction does what the recorded actions did: set their fields. */
export function actionsFile(actions, esm) {
	const table = Object.fromEntries(actions.map((a) =>
		[a.name, { set: a.set, keys: a.keys, returns: !!a.returns, effects: a.effects }]));
	return `// What these actions did while they were recorded (ui5-odata-vault): each sets the fields below
// on the entity it is called on. For SAP's UI5 tooling mock server (@sap-ux/ui5-middleware-fe-mockserver).
// Edit freely: recording again never overwrites this file.
const ACTIONS = ${JSON.stringify(table, null, "\t").replace(/\n/g, "\n")};

// a V2 function import's parameter from the URL: TravelUUID='A1' → "A1", ID=5 → 5
function fromUrl(odataRequest, name) {
	const raw = odataRequest?.allParams?.get(name);
	if (raw == null) return undefined;
	const quoted = /^(?:guid|datetime|datetimeoffset)?'(.*)'$/s.exec(raw);
	if (quoted) return quoted[1].replace(/''/g, "'");
	return /^-?\\d+(?:\\.\\d+)?$/.test(raw) ? Number(raw) : raw;
}

${esm ? "export default" : "module.exports ="} {
	async executeAction(actionDefinition, actionData, keys, odataRequest) {
		const name = String(actionDefinition.name).split(".").pop();
		const action = ACTIONS[name];
		if (!action) {
			return this.throwError(\`"\${name}" is not mocked\`, 501, { error: { message: \`"\${name}" is not mocked\` } });
		}
		const keyValues = keys && Object.keys(keys).length ? keys
			: Object.fromEntries(action.keys.map((key) => [key, actionData?.[key] ?? fromUrl(odataRequest, key)]));
		const entity = await this.base.getEntityInterface(action.set);
		const found = await entity.fetchEntries(keyValues, odataRequest);
		const current = Array.isArray(found) ? found[0] : found;
		if (!current) {
			return this.throwError(\`No \${action.set} \${JSON.stringify(keyValues)}\`, 404, { error: { message: "Not found" } });
		}
		const updated = { ...current, ...action.effects }; // updateEntry replaces the whole row
		await entity.updateEntry(keyValues, updated, action.effects, odataRequest);
		return action.returns ? updated : undefined;
	}
};
`;
}
