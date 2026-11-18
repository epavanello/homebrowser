/**
 * Plugin input and output are described with JSON Schema (the format of MCP tool schemas, easy
 * for an agent to write). Zod compiles them to validate values, and `schemaToType` gives the
 * script a TypeScript type for `input`, so the runner's type checker catches misuse before it
 * runs.
 */
import { z } from 'zod';

export type JsonSchema = Record<string, unknown>;

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/** A validator for `schema`, or an error message an agent can act on */
export function compileSchema(
	schema: unknown,
	what: string
): { ok: true; validator: z.ZodType } | { ok: false; error: string } {
	if (!isObject(schema)) return { ok: false, error: `${what} must be a JSON Schema object.` };
	try {
		return { ok: true, validator: z.fromJSONSchema(schema as z.core.JSONSchema.JSONSchema) };
	} catch (cause) {
		return {
			ok: false,
			error: `${what} is not a usable JSON Schema: ${cause instanceof Error ? cause.message : 'invalid'}`
		};
	}
}

/** Validates `value` (defaults of the schema applied), or a readable error */
export function parseValue(
	schema: JsonSchema,
	value: unknown,
	what: string
): { ok: true; data: unknown } | { ok: false; error: string } {
	const compiled = compileSchema(schema, what);
	if (!compiled.ok) return compiled;
	const parsed = compiled.validator.safeParse(value);
	return parsed.success
		? { ok: true, data: parsed.data }
		: { ok: false, error: `${what} does not match its schema:\n${z.prettifyError(parsed.error)}` };
}

const KEY = /^[A-Za-z_$][\w$]*$/;
const MAX_DEPTH = 8;

/** A TypeScript type for values of `schema` (best effort: `unknown` for what it cannot say) */
export function schemaToType(raw: unknown, depth = 0, root: unknown = raw): string {
	let schema = raw;
	// Local references (`#/$defs/Post`); recursion stops at MAX_DEPTH as `unknown`
	for (let hops = 0; isObject(schema) && typeof schema.$ref === 'string' && hops < 8; hops++) {
		let target: unknown = root;
		for (const part of schema.$ref.replace(/^#\/?/, '').split('/').filter(Boolean)) {
			target = isObject(target) ? target[part] : undefined;
		}
		schema = target;
	}
	if (!isObject(schema) || depth > MAX_DEPTH) return 'unknown';
	if (Array.isArray(schema.enum)) {
		const literals = schema.enum.map((value) => JSON.stringify(value)).filter(Boolean);
		return literals.length ? literals.join(' | ') : 'unknown';
	}
	if ('const' in schema) return JSON.stringify(schema.const) ?? 'unknown';
	for (const key of ['anyOf', 'oneOf'] as const) {
		const options = schema[key];
		if (Array.isArray(options) && options.length) {
			return options.map((option) => `(${schemaToType(option, depth + 1, root)})`).join(' | ');
		}
	}
	const type = schema.type;
	if (Array.isArray(type)) {
		return type
			.map((single) => `(${schemaToType({ ...schema, type: single }, depth + 1, root)})`)
			.join(' | ');
	}
	switch (type) {
		case 'string':
			return 'string';
		case 'number':
		case 'integer':
			return 'number';
		case 'boolean':
			return 'boolean';
		case 'null':
			return 'null';
		case 'array':
			return `Array<${schemaToType(schema.items, depth + 1, root)}>`;
		case 'object': {
			const properties = isObject(schema.properties) ? schema.properties : {};
			const required = Array.isArray(schema.required) ? schema.required : [];
			const fields = Object.entries(properties).map(([name, property]) => {
				const key = KEY.test(name) ? name : JSON.stringify(name);
				const optional = required.includes(name) ? '' : '?';
				return `${key}${optional}: ${schemaToType(property, depth + 1, root)}`;
			});
			const extra = schema.additionalProperties;
			if (extra === true || isObject(extra)) {
				fields.push(
					`[key: string]: ${extra === true ? 'unknown' : schemaToType(extra, depth + 1, root)}`
				);
			}
			return `{ ${fields.join('; ')} }`;
		}
		default:
			return 'unknown';
	}
}
