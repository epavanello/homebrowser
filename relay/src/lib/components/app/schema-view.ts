/**
 * Turns a JSON Schema into a tree of display nodes: what each field is called, what type it
 * has, whether it is required, and its constraints. Shapes it does not understand keep their
 * original JSON in `raw`, so the view can show them instead of guessing.
 */

export type SchemaNode = {
	/** Property name; `undefined` for the root, array items and variants */
	name?: string;
	/** Display label for the key when `name` is not a real property (`[item]`, `[key]`) */
	key?: string;
	required: boolean;
	/** `string`, `integer`, `object`, `enum`, `const`, `one of`, `any`, ... */
	type: string;
	nullable: boolean;
	description?: string;
	/** JSON-encoded default (`20`, `"for_you"`, `false`) */
	defaultValue?: string;
	/** Short chips: `1 to 100`, `date-time`, `pattern ^a`, `max 280 chars` */
	constraints: string[];
	/** Enum values or the const, JSON-encoded */
	values: string[];
	children: SchemaNode[];
	/** `anyOf` / `oneOf` alternatives */
	variants: SchemaNode[];
	/** Name of the `$defs` entry this node came from (`Post`) */
	ref?: string;
	/** True when `ref` is already being expanded higher up: shown as a reference, not unfolded again */
	recursive?: boolean;
	/** Shown instead of a type when the node could not be interpreted */
	raw?: unknown;
};

type Schema = Record<string, unknown>;

const MAX_DEPTH = 12;

const isRecord = (v: unknown): v is Schema =>
	typeof v === 'object' && v !== null && !Array.isArray(v);
const json = (v: unknown) => JSON.stringify(v);
const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);

/** `#/$defs/Post` -> `Post` */
const refName = (ref: string) =>
	decodeURIComponent(ref.split('/').pop() ?? ref)
		.replace(/~1/g, '/')
		.replace(/~0/g, '~');

/** Local `$ref`s only (`#/$defs/x`, `#/definitions/x`); anything else stays unresolved */
function deref(schema: Schema, root: Schema, depth = 0): Schema {
	const ref = schema.$ref;
	if (typeof ref !== 'string' || !ref.startsWith('#/') || depth > MAX_DEPTH) return schema;
	let target: unknown = root;
	for (const part of ref.slice(2).split('/')) {
		target = isRecord(target) ? target[part.replace(/~1/g, '/').replace(/~0/g, '~')] : undefined;
	}
	if (!isRecord(target)) return schema;
	const { $ref: _ref, ...rest } = schema;
	return deref({ ...target, ...rest }, root, depth + 1);
}

function constraintsOf(s: Schema): string[] {
	const out: string[] = [];
	const range = (min: unknown, max: unknown, unit = '') => {
		const a = typeof min === 'number';
		const b = typeof max === 'number';
		if (a && b) out.push(`${min} to ${max}${unit}`);
		else if (a) out.push(`min ${min}${unit}`);
		else if (b) out.push(`max ${max}${unit}`);
	};
	range(s.minimum, s.maximum);
	if (typeof s.exclusiveMinimum === 'number') out.push(`> ${s.exclusiveMinimum}`);
	if (typeof s.exclusiveMaximum === 'number') out.push(`< ${s.exclusiveMaximum}`);
	if (typeof s.multipleOf === 'number') out.push(`multiple of ${s.multipleOf}`);
	range(s.minLength, s.maxLength, ' chars');
	range(s.minItems, s.maxItems, ' items');
	range(s.minProperties, s.maxProperties, ' keys');
	if (typeof s.format === 'string') out.push(s.format);
	if (typeof s.pattern === 'string') out.push(`pattern ${s.pattern}`);
	if (s.uniqueItems === true) out.push('unique');
	return out;
}

function blank(partial: Partial<SchemaNode>): SchemaNode {
	return {
		required: false,
		type: 'any',
		nullable: false,
		constraints: [],
		values: [],
		children: [],
		variants: [],
		...partial
	};
}

const isNull = (s: unknown) =>
	isRecord(s) && (s.type === 'null' || ('const' in s && s.const === null));

/** `properties` as child nodes, required ones first in their declared order */
function propertiesOf(s: Schema, root: Schema, depth: number, refs: string[]): SchemaNode[] {
	const required = new Set(strings(s.required));
	const props = isRecord(s.properties) ? s.properties : {};
	const nodes = Object.entries(props).map(([name, sub]) =>
		parse(sub, root, { name, required: required.has(name) }, depth + 1, refs)
	);
	const extra = s.additionalProperties;
	if (isRecord(extra) && Object.keys(extra).length > 0) {
		nodes.push(parse(extra, root, { key: '[key]' }, depth + 1, refs));
	}
	return nodes;
}

export function parse(
	input: unknown,
	root: Schema,
	base: Partial<Pick<SchemaNode, 'name' | 'key' | 'required'>> = {},
	depth = 0,
	/** `$ref`s being expanded on the way down; meeting one again means a recursive definition */
	refs: string[] = []
): SchemaNode {
	const head = { required: false, ...base };
	if (input === true || input === undefined) return blank({ ...head, type: 'any' });
	if (!isRecord(input) || depth > MAX_DEPTH) return blank({ ...head, raw: input });

	let ref: string | undefined;
	if (typeof input.$ref === 'string' && input.$ref.startsWith('#/')) {
		ref = input.$ref;
		if (refs.includes(ref)) {
			const target = deref(input, root);
			return blank({
				...head,
				type: 'object',
				ref: refName(ref),
				recursive: true,
				description: typeof target.description === 'string' ? target.description : undefined
			});
		}
		refs = [...refs, ref];
	}

	const s = deref(input, root);
	const node = blank({
		...head,
		ref: ref ? refName(ref) : undefined,
		description: typeof s.description === 'string' ? s.description : undefined,
		defaultValue: 'default' in s ? json(s.default) : undefined,
		constraints: constraintsOf(s)
	});

	// Constructs we do not render: show the JSON, not a wrong interpretation
	if ('not' in s || 'if' in s || 'patternProperties' in s || 'prefixItems' in s) {
		return { ...node, type: 'custom', raw: s };
	}

	if ('const' in s) return { ...node, type: 'const', values: [json(s.const)] };
	if (Array.isArray(s.enum)) {
		const nullable = s.enum.includes(null);
		return {
			...node,
			type: 'enum',
			nullable,
			values: s.enum.filter((v) => v !== null).map(json)
		};
	}

	const alternatives = Array.isArray(s.anyOf) ? s.anyOf : Array.isArray(s.oneOf) ? s.oneOf : null;
	if (alternatives) {
		const nullable = alternatives.some(isNull);
		const rest = alternatives.filter((a) => !isNull(a));
		// `T | null` is one nullable T, not a choice
		if (rest.length === 1) {
			const inner = parse(rest[0], root, head, depth + 1, refs);
			return {
				...inner,
				nullable: true,
				description: node.description ?? inner.description,
				defaultValue: node.defaultValue ?? inner.defaultValue
			};
		}
		return {
			...node,
			type: 'one of',
			nullable,
			variants: rest.map((a) => parse(a, root, {}, depth + 1, refs))
		};
	}

	if (Array.isArray(s.allOf)) {
		const parts = s.allOf.map((p) => (isRecord(p) ? deref(p, root) : p));
		if (parts.every(isRecord)) {
			const merged: Schema = { ...s };
			delete merged.allOf;
			for (const part of parts) {
				merged.properties = {
					...(isRecord(merged.properties) ? merged.properties : {}),
					...(isRecord(part.properties) ? part.properties : {})
				};
				merged.required = [...strings(merged.required), ...strings(part.required)];
				for (const [k, v] of Object.entries(part)) if (!(k in merged)) merged[k] = v;
			}
			return parse(merged, root, head, depth + 1, refs);
		}
		return { ...node, type: 'custom', raw: s };
	}

	const rawTypes = Array.isArray(s.type)
		? strings(s.type)
		: typeof s.type === 'string'
			? [s.type]
			: [];
	const nullable = rawTypes.includes('null');
	const types = rawTypes.filter((t) => t !== 'null');
	const inferred = types.length === 0 && isRecord(s.properties) ? ['object'] : types;
	if (inferred.length === 0) return { ...node, type: 'any', nullable };

	if (inferred.length > 1) {
		return { ...node, type: inferred.join(' | '), nullable };
	}

	const type = inferred[0];
	if (type === 'object') {
		return { ...node, type, nullable, children: propertiesOf(s, root, depth, refs) };
	}
	if (type === 'array') {
		const items =
			s.items === undefined ? [] : [parse(s.items, root, { key: '[item]' }, depth + 1, refs)];
		return { ...node, type, nullable, children: items };
	}
	return { ...node, type, nullable };
}

export function parseSchema(schema: unknown): SchemaNode {
	return parse(schema, isRecord(schema) ? schema : {});
}

/** What a node holds when unfolded: an array shows its items' fields, not "1 field" */
export function contentOf(node: SchemaNode): { children: SchemaNode[]; variants: SchemaNode[] } {
	const item = node.type === 'array' ? node.children[0] : undefined;
	if (item && !item.recursive && (item.children.length > 0 || item.variants.length > 0)) {
		return { children: item.children, variants: item.variants };
	}
	if (item) return { children: [], variants: [] };
	return { children: node.children, variants: node.variants };
}

/** Nothing to unfold: a scalar, an enum, a reference */
const isSimple = (n: SchemaNode) => n.children.length === 0 && n.variants.length === 0 && !n.raw;

/** `string[]`, `→ Post`, `Post | null`, `string | number`: the one-line type of a node */
export function typeLabel(node: SchemaNode): string {
	let label = node.type;
	if (node.recursive) label = `→ ${node.ref}`;
	else if (node.type === 'array') {
		const item = node.children[0];
		if (item && isSimple(item) && item.values.length === 0) {
			label = `${typeLabel({ ...item, nullable: false })}[]`;
		} else if (item?.ref) label = `${typeLabel({ ...item, nullable: false })}[]`;
	} else if (
		node.type === 'one of' &&
		node.variants.every((v) => isSimple(v) && !v.values.length)
	) {
		label = node.variants.map((v) => typeLabel(v)).join(' | ');
	} else if (node.type === 'object' && node.ref) label = node.ref;
	return node.nullable ? `${label} | null` : label;
}
