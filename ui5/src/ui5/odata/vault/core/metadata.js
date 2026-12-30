// What the vault needs to know about a service, from the metadata as UI5's models have it.
sap.ui.define([], () => {
	"use strict";

	/**
	 * @typedef {object} SetInfo
	 * @property {string} type  the entity type
	 * @property {string[]} keys
	 * @property {Record<string, string>} properties  name → Edm type
	 * @property {Record<string, { set: string | null, many: boolean }>} navigation  name → the set it leads to
	 * @property {Record<string, [string, string][]>} joins  navigation → [own field, field of the other set]
	 * @property {Record<string, string>} labels
	 * @property {string[]} computed  fields only the server sets
	 * @property {string[]} cascade  navigations whose rows are deleted with the row
	 * @property {Record<string, string> | null} draft  qualified names of the actions edit, activate, prepare, discard;
	 *   null: no drafts
	 * @property {Record<string, string>} mediaTypes  a file's field → the field with its content type
	 *
	 * @typedef {{ version: "2.0" | "4.0", sets: Record<string, SetInfo> }} ServiceInfo
	 */

	const TERMS = {
		label: "@com.sap.vocabularies.Common.v1.Label",
		computed: "@Org.OData.Core.V1.Computed",
		mediaType: "@Org.OData.Core.V1.MediaType",
		draftRoot: "@com.sap.vocabularies.Common.v1.DraftRoot"
	};
	const DRAFT_ACTIONS = { edit: "EditAction", activate: "ActivationAction", prepare: "PreparationAction", discard: "DiscardAction" };
	const DRAFT_KEY = "IsActiveEntity";

	/** @param {{ keys: string[] }} info */
	const isDraftSet = (info) => info.keys.includes(DRAFT_KEY);

	/** Whether a navigation stays in the same document: from an order to its items, or back */
	function isInside(sets, name, nav) {
		const { navigation, cascade } = sets[name], target = sets[navigation[nav].set];
		return cascade.includes(nav) || !!target?.cascade.some((n) => target.navigation[n].set === name);
	}

	const mapValues = (object, change) => Object.fromEntries(
		Object.entries(object).map(([key, value]) => [key, change(value, key)]));
	const defined = (object) => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));
	const localName = (name) => name.slice(name.lastIndexOf(".") + 1);

	/** An order and its draft differ only in IsActiveEntity, which no constraint mentions */
	function joinDrafts(sets) {
		for (const [name, set] of Object.entries(sets).filter(([, info]) => isDraftSet(info))) {
			for (const [nav, join] of Object.entries(set.joins)) {
				const target = sets[set.navigation[nav].set];
				if (!target || !isDraftSet(target) || join.some(([own]) => own === DRAFT_KEY)) continue;
				// for a row outside of its document only the server knows whether the draft or the saved one is meant
				if (isInside(sets, name, nav)) set.joins[nav] = [...join, [DRAFT_KEY, DRAFT_KEY]];
				else delete set.joins[nav];
			}
		}
		return sets;
	}

	// ---------- V4: sap.ui.model.odata.v4.ODataMetaModel#requestData ----------

	function v4Type(csdl, name) {
		const type = csdl[name];
		if (!type) return { members: {}, annotations: {} };
		const base = v4Type(csdl, type.$BaseType);
		const own = Object.entries(type).filter(([member]) => !/^[$@]/.test(member));
		return {
			keys: type.$Key ?? base.keys,
			members: { ...base.members, ...Object.fromEntries(own) },
			annotations: { ...base.annotations,
				...Object.fromEntries(own.map(([member]) => [member, csdl.$Annotations?.[`${name}/${member}`] ?? {}])) }
		};
	}

	function v4Join(csdl, nav) {
		if (nav.$ReferentialConstraint) return Object.entries(nav.$ReferentialConstraint).filter(([own]) => !own.includes("@"));
		const back = nav.$Partner && v4Type(csdl, nav.$Type).members[nav.$Partner]?.$ReferentialConstraint;
		return back && Object.entries(back).filter(([own]) => !own.includes("@")).map(([other, own]) => [own, other]);
	}

	function v4Draft(annotations) {
		const root = annotations?.[TERMS.draftRoot];
		if (!root) return null;
		return mapValues(defined(mapValues(DRAFT_ACTIONS, (name) => root[name])), (action) => action.split("(")[0]);
	}

	/** @returns {ServiceInfo} */
	function fromV4(csdl) {
		const container = csdl[csdl.$EntityContainer];
		const entitySets = Object.entries(container).filter(([, { $kind }]) => $kind === "EntitySet" || $kind === "Singleton");
		const setOfType = Object.fromEntries(entitySets.toReversed().map(([name, { $Type }]) => [$Type, name]));
		const sets = mapValues(Object.fromEntries(entitySets), ({ $Type, $NavigationPropertyBinding: bindings }, name) => {
			const { keys = [], members, annotations } = v4Type(csdl, $Type);
			const of = (kind) => Object.fromEntries(Object.entries(members).filter(([, { $kind }]) => $kind === kind));
			const properties = of("Property"), navigation = of("NavigationProperty");
			const annotated = (term) => defined(mapValues(properties, (_, field) => annotations[field][term]));
			return {
				type: $Type,
				keys,
				properties: mapValues(properties, (p) => (p.$isCollection ? `Collection(${p.$Type})` : p.$Type)),
				navigation: mapValues(navigation, (nav, field) => (
					{ set: bindings?.[field]?.split("/").at(-1) ?? setOfType[nav.$Type] ?? null, many: !!nav.$isCollection })),
				joins: defined(mapValues(navigation, (nav) => v4Join(csdl, nav))),
				labels: annotated(TERMS.label),
				computed: Object.entries(annotated(TERMS.computed)).filter(([, is]) => is).map(([field]) => field),
				cascade: Object.keys(navigation).filter((field) => navigation[field].$OnDelete === "Cascade"),
				draft: v4Draft(csdl.$Annotations?.[`${csdl.$EntityContainer}/${name}`]),
				mediaTypes: defined(mapValues(annotated(TERMS.mediaType), (type) => type.$Path))
			};
		});
		return { version: "4.0", sets: joinDrafts(sets) };
	}

	// ---------- V2: sap.ui.model.odata.v2.ODataModel#getServiceMetadata ----------

	const extension = (element, name) => element.extensions?.find((e) => e.name === name)?.value;
	const byName = (list = []) => Object.fromEntries(list.map((element) => [element.name, element]));

	/** All schemas in one, by qualified name @returns {any} */
	function v2Schema({ dataServices: { schema } }) {
		const all = (kind) => Object.fromEntries(schema.flatMap((s) => (
			(s[kind] ?? []).map((element) => [`${s.namespace}.${element.name}`, element]))));
		return {
			types: all("entityType"), associations: all("association"),
			containers: schema.flatMap(({ entityContainer = [] }) => entityContainer),
			annotations: Object.fromEntries(schema.flatMap(({ annotations = [] }) => (
				annotations.map(({ target, annotation = [] }) => [target, annotation]))))
		};
	}

	function v2Type({ types, annotations }, name) {
		const type = types[name];
		if (!type) return { properties: {}, navigation: {} };
		const base = v2Type({ types, annotations }, type.baseType);
		const annotated = (field, term) => annotations[`${name}/${field}`]?.find((a) => localName(a.term) === term);
		const properties = mapValues(byName(type.property), (property, field) => {
			const label = annotated(field, "Label"), computed = annotated(field, "Computed");
			return {
				type: property.type,
				label: extension(property, "label") ?? (label && (label.string ?? extension(label, "String"))),
				isComputed: extension(property, "creatable") === "false"
					|| (!!computed && extension(computed, "Bool") !== "false")
			};
		});
		return {
			keys: type.key?.propertyRef.map((key) => key.name) ?? base.keys,
			properties: { ...base.properties, ...properties },
			navigation: { ...base.navigation, ...byName(type.navigationProperty) }
		};
	}

	/** The two ends of a navigation's association */
	function v2Ends({ associations, containers }, { relationship, fromRole, toRole }) {
		const association = associations[relationship];
		const end = (role) => association?.end.find((e) => e.role === role);
		const linked = containers.flatMap((c) => c.associationSet ?? []).find((s) => s.association === relationship);
		const set = linked?.end.find((e) => e.role === toRole)?.entitySet;
		return { association, from: end(fromRole), to: end(toRole), set };
	}

	function v2Join({ association }, { toRole }) {
		const constraint = association?.referentialConstraint;
		if (!constraint) return undefined;
		const { principal, dependent } = constraint;
		const [own, other] = principal.role === toRole ? [dependent, principal] : [principal, dependent];
		return own.propertyRef.map((field, i) => [field.name, other.propertyRef[i].name]);
	}

	/** @returns {ServiceInfo} */
	function fromV2(metadata) {
		const schema = v2Schema(metadata), entitySets = schema.containers.flatMap((c) => c.entitySet ?? []);
		const setOfType = Object.fromEntries(entitySets.toReversed().map(({ name, entityType }) => [entityType, name]));
		const sets = mapValues(byName(entitySets), ({ entityType }) => {
			const { keys = [], properties, navigation } = v2Type(schema, entityType);
			const ends = mapValues(navigation, (nav) => v2Ends(schema, nav));
			return {
				type: entityType,
				keys,
				properties: mapValues(properties, (p) => p.type),
				navigation: mapValues(ends, ({ set, to }) => (
					{ set: set ?? setOfType[to?.type] ?? null, many: to?.multiplicity === "*" })),
				joins: defined(mapValues(navigation, (nav, field) => v2Join(ends[field], nav))),
				labels: defined(mapValues(properties, (p) => p.label)),
				computed: Object.keys(properties).filter((field) => properties[field].isComputed),
				cascade: Object.keys(ends).filter((field) => ends[field].from?.onDelete?.action === "Cascade"),
				draft: keys.includes(DRAFT_KEY) ? {} : null, // their actions are function imports: not offline
				mediaTypes: {}
			};
		});
		return { version: "2.0", sets: joinDrafts(sets) };
	}

	return { isDraftSet, isInside, fromV4, fromV2 };
});
