// An OData service's $metadata (V2 or V4), read for what recording data needs: the entity sets,
// their keys and property types, where each navigation property leads, and which fields hold
// personal data (for pseudonymising).

import { all, childrenOf, parseXml } from "./xml.js";

/**
 * @typedef {object} EntitySetInfo
 * @property {string} type  the entity type, namespace-qualified
 * @property {string[]} keys
 * @property {Record<string, string>} properties  name → Edm type
 * @property {Record<string, { set: string | null, many: boolean }>} navigation  name → the set it leads to
 * @property {Record<string, [string, string][]>} joins  navigation → [own field, field of the other set]
 *   pairs, from the referential constraints (its own, or those of the way back)
 * @property {Record<string, string>} labels  field → its label (Common.Label written at the field, sap:label)
 * @property {string[]} computed  fields only the server sets (Core.Computed, sap:creatable)
 * @property {string[]} cascade  navigations whose rows are deleted with the row (a composition's items)
 * @property {Record<string, string> | null} draft  the actions for its drafts, their names without the namespace:
 *   edit, activate, prepare, discard (Common.DraftRoot); null: it has none
 * @property {Record<string, string>} mediaTypes  an image's or file's field → the field with its content type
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

const DRAFT_KEY = "IsActiveEntity";
/** Whether a set holds drafts next to the saved rows @param {EntitySetInfo} info */
export const isDraftSet = (info) => info.keys.includes(DRAFT_KEY);

/** Whether a navigation stays in the same document: from an order to its items, or back */
export function isInside(sets, name, nav) {
	const { navigation, cascade } = sets[name], target = sets[navigation[nav].set];
	return cascade.includes(nav) || !!target?.cascade.some((n) => target.navigation[n].set === name);
}

/** Whether an element itself carries Core.Computed */
const isComputed = (element) => childrenOf(element, "Annotation")
	.some((a) => /\.Computed$/.test(a.attrs.Term ?? "") && a.attrs.Bool !== "false");

/** The field that holds the content type of a file (Core.MediaType) */
const mediaTypeIn = (element) => childrenOf(element, "Annotation")
	.find((a) => /\.MediaType$/.test(a.attrs.Term ?? ""))?.attrs.Path;

const DRAFT_ACTIONS = { EditAction: "edit", ActivationAction: "activate", PreparationAction: "prepare",
	DiscardAction: "discard" };
/** The actions in a Common.DraftRoot, without their namespace and binding: "SAP__self.Edit(ns.Type)" → "Edit" */
function draftActions(element) {
	const root = childrenOf(element, "Annotation").find((a) => /\.DraftRoot$/.test(a.attrs.Term ?? ""));
	const [record] = root ? childrenOf(root, "Record") : [];
	if (!record) return null;
	return Object.fromEntries(childrenOf(record, "PropertyValue")
		.filter((p) => DRAFT_ACTIONS[p.attrs.Property] && p.attrs.String)
		.map((p) => [DRAFT_ACTIONS[p.attrs.Property], p.attrs.String.split("(")[0].split(".").at(-1)]));
}

/** The text of a Common.Label written directly in an element */
const labelIn = (element) => childrenOf(element, "Annotation")
	.find((a) => /\.Label$/.test(a.attrs.Term ?? ""))?.attrs.String;

/**
 * @param {string} xml  the $metadata document
 * @returns {ServiceMetadata}
 */
export function parseMetadata(xml) {
	const root = parseXml(xml);
	const version = /^4/.test(root.attrs.Version ?? "") ? "4.0" : "2.0";
	const schemas = all(root, "Schema");
	// aliases and namespaces both qualify names: SAP.Type and com.sap.Type mean the same
	const alias = new Map(schemas.filter((s) => s.attrs.Alias).map((s) => [s.attrs.Alias, s.attrs.Namespace]));
	const qualify = (name) => {
		const dot = name.lastIndexOf(".");
		if (dot < 0) return name;
		const ns = name.slice(0, dot);
		return `${alias.get(ns) ?? ns}${name.slice(dot)}`;
	};
	const strip = (type) => type.replace(/^Collection\((.*)\)$/, "$1");

	// qualified name → { keys, properties, personal, nav: [{ name, type?, many, relationship?, toRole? }], base }
	const types = new Map();
	const associations = new Map(); // V2: qualified association → { role: { type, many } }
	/** V2: qualified association → the fields that connect its two sides */
	const constraints = new Map();
	for (const schema of schemas) {
		const ns = schema.attrs.Namespace;
		for (const t of [...childrenOf(schema, "EntityType"), ...childrenOf(schema, "ComplexType")]) {
			const key = childrenOf(t, "Key")[0];
			types.set(`${ns}.${t.attrs.Name}`, {
				keys: key ? childrenOf(key, "PropertyRef").map((r) => r.attrs.Name) : null,
				properties: Object.fromEntries(childrenOf(t, "Property").map((p) => [p.attrs.Name, p.attrs.Type])),
				personal: childrenOf(t, "Property").filter((p) => PERSONAL_SEMANTICS.has(p.attrs.semantics)
					|| childrenOf(p, "Annotation").some((a) => PERSONAL_TERMS.test(qualify(a.attrs.Term ?? "")))).map((p) => p.attrs.Name),
				nav: childrenOf(t, "NavigationProperty").map((n) => ({
					name: n.attrs.Name, type: n.attrs.Type && qualify(strip(n.attrs.Type)), many: /^Collection\(/.test(n.attrs.Type ?? ""),
					partner: n.attrs.Partner,
					cascade: childrenOf(n, "OnDelete")[0]?.attrs.Action === "Cascade",
					constraints: childrenOf(n, "ReferentialConstraint").map((c) => [c.attrs.Property, c.attrs.ReferencedProperty]),
					relationship: n.attrs.Relationship && qualify(n.attrs.Relationship), toRole: n.attrs.ToRole,
					fromRole: n.attrs.FromRole
				})),
				computed: childrenOf(t, "Property").filter((p) => isComputed(p) || p.attrs.creatable === "false").map((p) => p.attrs.Name),
				labels: Object.fromEntries(childrenOf(t, "Property")
					.map((p) => [p.attrs.Name, p.attrs.label ?? labelIn(p)]).filter(([, l]) => l)),
				mediaTypes: Object.fromEntries(childrenOf(t, "Property").map((p) => [p.attrs.Name, mediaTypeIn(p)]).filter(([, f]) => f)),
				base: t.attrs.BaseType && qualify(t.attrs.BaseType)
			});
		}
		for (const a of childrenOf(schema, "Association")) {
			associations.set(`${ns}.${a.attrs.Name}`, Object.fromEntries(childrenOf(a, "End").map((e) =>
				[e.attrs.Role, { type: qualify(e.attrs.Type), many: e.attrs.Multiplicity === "*",
					cascade: childrenOf(e, "OnDelete")[0]?.attrs.Action === "Cascade" }])));
			const [constraint] = childrenOf(a, "ReferentialConstraint");
			const side = (kind) => {
				const [found] = constraint ? childrenOf(constraint, kind) : [];
				return found && { role: found.attrs.Role, fields: childrenOf(found, "PropertyRef").map((r) => r.attrs.Name) };
			};
			const principal = side("Principal"), dependent = side("Dependent");
			if (principal && dependent) constraints.set(`${ns}.${a.attrs.Name}`, { principal, dependent });
		}
	}
	// personal data from Annotations blocks: Target="ns.Type/Property"
	for (const block of all(root, "Annotations")) {
		const [target, prop] = (block.attrs.Target ?? "").split("/");
		if (prop && isComputed(block)) types.get(qualify(target))?.computed.push(prop);
		const mediaType = mediaTypeIn(block);
		if (prop && mediaType && types.has(qualify(target))) types.get(qualify(target)).mediaTypes[prop] = mediaType;
		const label = labelIn(block);
		if (prop && label && types.has(qualify(target))) types.get(qualify(target)).labels[prop] = label;
		if (!prop || !childrenOf(block, "Annotation").some((a) => PERSONAL_TERMS.test(qualify(a.attrs.Term ?? "")))) continue;
		types.get(qualify(target))?.personal.push(prop);
	}
	const resolved = (name) => { // a type with its base types' keys, properties and navigation
		const t = types.get(name);
		if (!t) return null;
		const base = t.base ? resolved(t.base) : null;
		return {
			keys: t.keys ?? base?.keys ?? [],
			properties: { ...base?.properties, ...t.properties },
			labels: { ...base?.labels, ...t.labels },
			mediaTypes: { ...base?.mediaTypes, ...t.mediaTypes },
			computed: [...base?.computed ?? [], ...t.computed],
			personal: [...new Set([...(base?.personal ?? []), ...t.personal])],
			nav: [...(base?.nav ?? []), ...t.nav]
		};
	};

	const sets = {};
	const setOfType = {};
	const bindings = new Map(); // V4: set → { path → target set }
	const assocSets = new Map(); // V2: association → { role → set }
	for (const container of all(root, "EntityContainer")) {
		for (const s of [...childrenOf(container, "EntitySet"), ...childrenOf(container, "Singleton")]) {
			const type = qualify(s.attrs.EntityType ?? s.attrs.Type);
			bindings.set(s.attrs.Name, Object.fromEntries(childrenOf(s, "NavigationPropertyBinding").map((b) =>
				[b.attrs.Path, b.attrs.Target.split("/").at(-1)])));
			sets[s.attrs.Name] = {
				type, keys: [], properties: {}, navigation: {}, joins: {}, labels: {}, mediaTypes: {}, personal: [],
				computed: [], cascade: [], draft: draftActions(s)
			};
			setOfType[type] ??= s.attrs.Name;
		}
		for (const a of childrenOf(container, "AssociationSet")) {
			assocSets.set(qualify(a.attrs.Association), Object.fromEntries(childrenOf(a, "End").map((e) => [e.attrs.Role, e.attrs.EntitySet])));
		}
	}
	for (const [name, set] of Object.entries(sets)) {
		const t = resolved(set.type);
		if (!t) continue;
		set.keys = t.keys;
		set.properties = t.properties;
		set.personal = t.personal;
		set.labels = t.labels;
		set.mediaTypes = t.mediaTypes;
		set.computed = t.computed;
		set.cascade = t.nav.filter((n) => n.cascade).map((n) => n.name);
		for (const nav of t.nav) {
			if (version === "4.0") {
				const target = bindings.get(name)?.[nav.name] ?? setOfType[nav.type] ?? null;
				set.navigation[nav.name] = { set: target, many: nav.many };
				const back = nav.partner && resolved(nav.type)?.nav.find((n) => n.name === nav.partner);
				const join = nav.constraints.length ? nav.constraints
					: back?.constraints.map(([own, other]) => [other, own]);
				if (join?.length) set.joins[nav.name] = join;
			} else {
				const end = associations.get(nav.relationship)?.[nav.toRole];
				const target = assocSets.get(nav.relationship)?.[nav.toRole] ?? (end && setOfType[end.type]) ?? null;
				set.navigation[nav.name] = { set: target, many: !!end?.many };
				if (associations.get(nav.relationship)?.[nav.fromRole]?.cascade) set.cascade.push(nav.name);
				const known = constraints.get(nav.relationship);
				if (known) {
					const [own, other] = known.principal.role === nav.toRole
						? [known.dependent, known.principal] : [known.principal, known.dependent];
					set.joins[nav.name] = own.fields.map((field, i) => [field, other.fields[i]]);
				}
			}
		}
	}
	// drafts: an order and its draft differ only in IsActiveEntity, which no constraint mentions
	for (const [name, set] of Object.entries(sets)) {
		for (const [nav, join] of Object.entries(set.joins)) {
			const target = sets[set.navigation[nav].set];
			if (!target || !isDraftSet(set) || !isDraftSet(target) || join.some(([own]) => own === DRAFT_KEY)) continue;
			// a draft's own rows are drafts; for a row outside of its document, only the server knows
			if (isInside(sets, name, nav)) set.joins[nav] = [...join, [DRAFT_KEY, DRAFT_KEY]];
			else delete set.joins[nav];
		}
	}
	for (const block of all(root, "Annotations")) {
		const set = sets[(block.attrs.Target ?? "").split("/")[1]];
		if (set) set.draft ??= draftActions(block);
	}
	const actions = {};
	for (const schema of schemas) {
		for (const a of [...childrenOf(schema, "Action"), ...childrenOf(schema, "Function")]) {
			const parameters = childrenOf(a, "Parameter");
			const bound = a.attrs.IsBound === "true";
			const type = bound && parameters[0] ? qualify(strip(parameters[0].attrs.Type)) : null;
			actions[a.attrs.Name] ??= {
				set: type ? setOfType[type] ?? null : null, bound, returns: childrenOf(a, "ReturnType").length > 0,
				parameters: parameters.map((p) => p.attrs.Name)
			};
		}
	}
	for (const container of all(root, "EntityContainer")) {
		// V2: the mock server calls a function import in its entity set's file when it names the set
		// (EntitySet) or the type it acts on (sap:action-for); else in EntityContainer.js
		for (const f of childrenOf(container, "FunctionImport")) {
			const forType = f.attrs["action-for"] && qualify(f.attrs["action-for"]);
			const set = f.attrs.EntitySet ?? (forType ? setOfType[forType] ?? null : null);
			actions[f.attrs.Name] = {
				set, bound: !!set, returns: !!f.attrs.ReturnType,
				parameters: childrenOf(f, "Parameter").map((p) => p.attrs.Name)
			};
		}
	}
	return { version, sets, setOfType, actions };
}
