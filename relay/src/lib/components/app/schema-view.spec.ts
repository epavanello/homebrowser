import { describe, expect, it } from 'vitest';
import { contentOf, parseSchema, typeLabel } from './schema-view.ts';

const post = {
	type: 'object',
	properties: {
		id: { type: 'string' },
		quoted: { anyOf: [{ $ref: '#/$defs/Post' }, { type: 'null' }] },
		replies: { type: 'array', items: { $ref: '#/$defs/Post' } }
	}
};
const schema = {
	type: 'object',
	properties: { posts: { type: 'array', items: { $ref: '#/$defs/Post' } } },
	$defs: { Post: post }
};

describe('parseSchema', () => {
	it('shows a recursive $ref as a reference instead of expanding it again', () => {
		const posts = parseSchema(schema).children[0];
		expect(typeLabel(posts)).toBe('Post[]');
		const fields = contentOf(posts).children;
		expect(fields.map((f) => f.name)).toEqual(['id', 'quoted', 'replies']);
		expect(typeLabel(fields[1])).toBe('→ Post | null');
		expect(fields[1].children).toEqual([]);
		expect(typeLabel(fields[2])).toBe('→ Post[]');
	});

	it('reads a union of simple types as one label', () => {
		const node = parseSchema({
			anyOf: [{ type: 'string' }, { type: 'integer' }, { type: 'null' }]
		});
		expect(typeLabel(node)).toBe('string | integer | null');
		expect(node.raw).toBeUndefined();
	});

	it('keeps raw JSON only for unknown shapes', () => {
		expect(parseSchema({ not: { type: 'string' } }).raw).toBeDefined();
		expect(parseSchema({ type: 'string' }).raw).toBeUndefined();
	});
});
