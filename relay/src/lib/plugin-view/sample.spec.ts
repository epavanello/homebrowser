import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { parseValue } from '#lib/server/plugins/schemas.ts';
import { freshDates, sampleFromSchema } from './sample.ts';

const manifest = (name: string) =>
	JSON.parse(
		readFileSync(
			join(import.meta.dirname, '..', '..', '..', '..', 'plugins', name, 'plugin.json'),
			'utf8'
		)
	) as { outputSchema: Record<string, unknown> };

describe('sample data from a schema', () => {
	test.each(['x.home-timeline', 'reddit.feed'])(
		'matches the output schema of %s (recursive $defs included)',
		(name) => {
			const schema = manifest(name).outputSchema;
			const sample = sampleFromSchema(schema) as { posts: unknown[] };
			expect(parseValue(schema, sample, 'sample').ok).toBe(true);
			expect(sample.posts).toHaveLength(3);
		}
	);

	test('guesses values from field names', () => {
		const sample = sampleFromSchema({
			type: 'object',
			properties: {
				author: { type: 'string' },
				createdAt: { type: 'string' },
				likes: { type: 'integer' },
				avatar: { type: ['string', 'null'] },
				kind: { enum: ['text', 'link'] }
			}
		}) as Record<string, unknown>;
		expect(sample.author).toBe('Ada Rivers');
		expect(String(sample.createdAt)).toMatch(/^2026-/);
		expect(sample.likes).toBe(340);
		expect(sample.avatar).toBeNull();
		expect(sample.kind).toBe('text');
	});

	test('example dates move to just before now, keeping their gaps', () => {
		const now = Date.parse('2027-03-01T12:00:00.000Z');
		const moved = freshDates(
			{ a: '2026-01-01T10:00:00.000Z', list: [{ b: '2026-01-01T08:00:00.000Z' }], c: 'text' },
			now,
			60_000
		) as { a: string; list: { b: string }[]; c: string };
		expect(moved.a).toBe('2027-03-01T11:59:00.000Z');
		expect(moved.list[0]!.b).toBe('2027-03-01T09:59:00.000Z');
		expect(moved.c).toBe('text');
	});
});
