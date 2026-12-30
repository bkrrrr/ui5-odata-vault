// An OData service's $metadata (V2 or V4), read for what recording data needs. The recorder also runs without UI5.

import { all, childrenOf, parseXml } from "./xml.js";

/**
 * @typedef {object} EntitySetInfo
 * @property {string} type  the entity type, namespace-qualified
 * @property {string[]} keys
 * @property {Record<string, string>} properties  name → Edm type
 * @property {Record<string, { set: string | null, many: boolean }>} navigation  name → the set it leads to
 * @property {string[]} personal  fields that hold personal data (annotations, sap:semantics)
 *
 * @typedef {object} ServiceMetadata
 * @property {"2.0" | "4.0"} version
 * @property {Record<string, EntitySetInfo>} sets
 * @property {Record<string, string>} setOfType  entity type → its (first) entity set
 * @property {Record<string, { set: string | null, bound: boolean, returns: boolean, parameters: string[] }>} actions
 *   actions and functions (V4), function imports (V2) by name: the entity set they act on, and whether
 *   the mock server calls them in that set's file (bound) or in EntityContainer.js
 */

const PERSONAL_TERMS = /(?:^|\.)(?:PersonalData(?:\.v1)?\.(?:IsPotentiallyPersonal|IsPotentiallySensitive))$/;
const PERSONAL_SEMANTICS = new Set(["email", "tel", "givenname", "familyname", "middlename", "name", "nickname",
	"honorific", "suffix", "street", "city", "zip", "country", "bday", "pobox", "org", "title"]);

const nameOf = (element) => element.attrs.Name;
const strip = (type) => type.replace(/^Collection\((.*)\)$/, "$1");
const byName = (elements, value) => Object.fromEntries(elements.map((element) => [nameOf(element), value(element)]));

/** Aliases and namespaces both qualify names: SAP.Type and com.sap.Type mean the same */
function qualifierOf(schemas) {
	const namespaces = new Map(schemas.map(({ attrs }) => [attrs.Alias, attrs.Namespace]));
	return (name) => {
		const dot = name.lastIndexOf("."), prefix = name.slice(0, Math.max(dot, 0));
		return dot < 0 ? name : `${namespaces.get(prefix) ?? prefix}${name.slice(dot)}`;
	};
}

const isPersonal = (element, qualify) => childrenOf(element, "Annotation")
	.some(({ attrs }) => PERSONAL_TERMS.test(qualify(attrs.Term ?? "")));

function readType(element, qualify) {
	const [key] = childrenOf(element, "Key"), properties = childrenOf(element, "Property");
	const isPersonalData = (p) => PERSONAL_SEMANTICS.has(p.attrs.semantics) || isPersonal(p, qualify);
	return {
		keys: key ? childrenOf(key, "PropertyRef").map(nameOf) : null,
		properties: byName(properties, ({ attrs }) => attrs.Type),
		personal: properties.filter(isPersonalData).map(nameOf),
		nav: childrenOf(element, "NavigationProperty").map(({ attrs: { Name, Type = "", Relationship, ToRole } }) => ({
			name: Name, type: Type && qualify(strip(Type)), many: Type.startsWith("Collection("),
			relationship: Relationship && qualify(Relationship), toRole: ToRole
		})),
		base: element.attrs.BaseType && qualify(element.attrs.BaseType)
	};
}

function readTypes(root, schemas, qualify) {
	const types = new Map(schemas.flatMap((schema) => (
		[...childrenOf(schema, "EntityType"), ...childrenOf(schema, "ComplexType")]
			.map((type) => [`${schema.attrs.Namespace}.${nameOf(type)}`, readType(type, qualify)]))));
	for (const block of all(root, "Annotations")) {
		const [target, property] = (block.attrs.Target ?? "").split("/");
		if (property && isPersonal(block, qualify)) types.get(qualify(target))?.personal.push(property);
	}
	return types;
}

function withBase(types, name) {
	const type = types.get(name);
	if (!type) return { keys: [], properties: {}, personal: [], nav: [] };
	const base = withBase(types, type.base);
	return {
		keys: type.keys ?? base.keys,
		properties: { ...base.properties, ...type.properties },
		personal: [...new Set([...base.personal, ...type.personal])],
		nav: [...base.nav, ...type.nav]
	};
}

/** V2: association → role → what is at this end */
function readAssociations({ schemas, containers, qualify }) {
	const ends = (element, value) => Object.fromEntries(childrenOf(element, "End")
		.map(({ attrs }) => [attrs.Role, value(attrs)]));
	const types = new Map(schemas.flatMap((schema) => childrenOf(schema, "Association").map((a) => (
		[`${schema.attrs.Namespace}.${nameOf(a)}`,
			ends(a, ({ Type, Multiplicity }) => ({ type: qualify(Type), many: Multiplicity === "*" }))]))));
	const sets = new Map(containers.flatMap((container) => childrenOf(container, "AssociationSet")
		.map((a) => [qualify(a.attrs.Association), ends(a, ({ EntitySet }) => EntitySet)])));
	return { types, sets };
}

/** Where a navigation leads: the named set, or that of the type */
function navigationOf(document, element, nav) {
	if (document.version === "4.0") {
		const binding = childrenOf(element, "NavigationPropertyBinding").find(({ attrs }) => attrs.Path === nav.name);
		return { set: binding?.attrs.Target.split("/").at(-1), type: nav.type, many: nav.many };
	}
	const { types, sets } = document.associations;
	const { type, many = false } = types.get(nav.relationship)?.[nav.toRole] ?? {};
	return { set: sets.get(nav.relationship)?.[nav.toRole], type, many };
}

function readSets(document) {
	const { containers, qualify, types } = document;
	const elements = containers.flatMap((c) => [...childrenOf(c, "EntitySet"), ...childrenOf(c, "Singleton")]);
	const typeOf = ({ attrs }) => qualify(attrs.EntityType ?? attrs.Type);
	const setOfType = Object.fromEntries(elements.toReversed().map((element) => [typeOf(element), nameOf(element)]));
	const sets = byName(elements, (element) => {
		const { nav: navs, ...type } = withBase(types, typeOf(element));
		const navigation = navs.map((nav) => {
			const { set, type: target, many } = navigationOf(document, element, nav);
			return [nav.name, { set: set ?? setOfType[target] ?? null, many }];
		});
		return { type: typeOf(element), ...type, navigation: Object.fromEntries(navigation) };
	});
	return { sets, setOfType };
}

function readAction(element, qualify, setOfType) {
	const parameters = childrenOf(element, "Parameter"), bound = element.attrs.IsBound === "true";
	const type = bound && parameters[0] ? qualify(strip(parameters[0].attrs.Type)) : null;
	return { set: setOfType[type] ?? null, bound, returns: childrenOf(element, "ReturnType").length > 0,
		parameters: parameters.map(nameOf) };
}

/** V2: the mock server calls it in its entity set's file when it names the set or the type it acts on */
function readFunctionImport(element, qualify, setOfType) {
	const { EntitySet, ReturnType, "action-for": forType } = element.attrs;
	const set = EntitySet ?? (forType && setOfType[qualify(forType)]) ?? null;
	return { set, bound: !!set, returns: !!ReturnType, parameters: childrenOf(element, "Parameter").map(nameOf) };
}

function readActions({ schemas, containers, qualify }, setOfType) {
	const actions = schemas.flatMap((schema) => [...childrenOf(schema, "Action"), ...childrenOf(schema, "Function")]);
	const imports = containers.flatMap((container) => childrenOf(container, "FunctionImport"));
	return {
		...byName(actions.toReversed(), (action) => readAction(action, qualify, setOfType)), // of overloads the first
		...byName(imports, (element) => readFunctionImport(element, qualify, setOfType))
	};
}

/**
 * @param {string} xml  the $metadata document
 * @returns {ServiceMetadata}
 */
export function parseMetadata(xml) {
	const root = parseXml(xml), schemas = all(root, "Schema"), containers = all(root, "EntityContainer");
	const version = /^4/.test(root.attrs.Version ?? "") ? "4.0" : "2.0";
	const qualify = qualifierOf(schemas), types = readTypes(root, schemas, qualify);
	const associations = readAssociations({ schemas, containers, qualify });
	const { sets, setOfType } = readSets({ version, containers, qualify, types, associations });
	return { version, sets, setOfType, actions: readActions({ schemas, containers, qualify }, setOfType) };
}
