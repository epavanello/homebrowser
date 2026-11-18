import { describe, expect, test, vi } from 'vitest';

vi.mock('#lib/server/db/index.ts', () => ({ db: {} }));
vi.mock('#lib/server/activity.ts', () => ({ record: async () => {} }));

const { slugify } = await import('./machines.ts');

describe('machine slugs', () => {
	test('names become short, readable identifiers', () => {
		expect(slugify('Home desktop')).toBe('home-desktop');
		expect(slugify('  Office laptop (2) ')).toBe('office-laptop-2');
		expect(slugify('Café Zürich')).toBe('cafe-zurich');
	});
	test('a name without letters still gets a slug', () => {
		expect(slugify('!!!')).toBe('machine');
	});
});
