import { describe, expect, test } from 'vitest';
import { compileSchema, parseValue, schemaToType } from './schemas.ts';

const timeline = {
	type: 'object',
	properties: {
		count: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
		account: { type: 'string' },
		mode: { enum: ['latest', 'top'] }
	},
	required: ['account']
};

describe('plugin schemas', () => {
	test('input is validated, with the schema defaults applied', () => {
		expect(parseValue(timeline, { account: 'me' }, 'The input')).toEqual({
			ok: true,
			data: { account: 'me', count: 20 }
		});
		const wrong = parseValue(timeline, { count: 500 }, 'The input');
		expect(wrong.ok).toBe(false);
	});

	test('the script gets a TypeScript type for input', () => {
		expect(schemaToType(timeline)).toBe(
			'{ count?: number; account: string; mode?: "latest" | "top" }'
		);
		expect(schemaToType({ type: 'array', items: { type: 'string' } })).toBe('Array<string>');
		expect(schemaToType({ type: 'object', properties: { 'a-b': { type: 'boolean' } } })).toBe(
			'{ "a-b"?: boolean }'
		);
	});

	test('something that is not a schema is refused with a reason', () => {
		expect(compileSchema('string', 'inputSchema').ok).toBe(false);
	});
});

describe('plugin schemas with definitions', () => {
	test('recursive $defs validate results', () => {
		const schema = {
			type: 'object',
			properties: { posts: { type: 'array', items: { $ref: '#/$defs/Post' } } },
			$defs: {
				Post: {
					type: 'object',
					required: ['text'],
					properties: {
						text: { type: 'string' },
						quoted: { anyOf: [{ $ref: '#/$defs/Post' }, { type: 'null' }] }
					}
				}
			}
		};
		expect(
			parseValue(schema, { posts: [{ text: 'a', quoted: { text: 'b', quoted: null } }] }, 'R').ok
		).toBe(true);
		expect(parseValue(schema, { posts: [{ quoted: null }] }, 'R').ok).toBe(false);
	});
});
