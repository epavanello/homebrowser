import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import { chunkNumber, flag } from './inputs.ts';

describe('tool inputs', () => {
	const schema = z.object({ page: chunkNumber.optional() });

	test('a chunk number given as a numeric string is taken as the number', () => {
		expect(schema.parse({ page: 2 })).toEqual({ page: 2 });
		expect(schema.parse({ page: '2' })).toEqual({ page: 2 });
		expect(schema.parse({ page: ' 3 ' })).toEqual({ page: 3 });
		expect(schema.parse({})).toEqual({});
	});

	test('anything else is still refused', () => {
		for (const page of ['x', '', '0', '1.5', 0, 1001, 2.5, true, null]) {
			expect(schema.safeParse({ page }).success, JSON.stringify(page)).toBe(false);
		}
	});

	test('the published schema stays an integer', () => {
		expect(z.toJSONSchema(schema, { io: 'input' }).properties?.page).toEqual({
			type: 'integer',
			minimum: 1,
			maximum: 1000
		});
	});

	test('a flag given as "true" / "false" is taken as the boolean; the schema stays boolean', () => {
		const flags = z.object({ marks: flag.optional() });
		expect(flags.parse({ marks: true })).toEqual({ marks: true });
		expect(flags.parse({ marks: 'true' })).toEqual({ marks: true });
		expect(flags.parse({ marks: ' False ' })).toEqual({ marks: false });
		expect(flags.parse({})).toEqual({});
		for (const marks of ['yes', '', 1, null]) {
			expect(flags.safeParse({ marks }).success, JSON.stringify(marks)).toBe(false);
		}
		expect(z.toJSONSchema(flags, { io: 'input' }).properties?.marks).toEqual({ type: 'boolean' });
	});
});
