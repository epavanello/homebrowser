import { describe, expect, test, vi } from 'vitest';

vi.mock('#lib/server/db/index.ts', () => ({ db: {} }));
vi.mock('#lib/server/activity.ts', () => ({ record: async () => {} }));

const { slugify } = await import('./machines.ts');

describe('machine slugs', () => {
	test('names become short, readable identifiers', () => {
		expect(slugify('Raspberry Pi di casa')).toBe('raspberry-pi-di-casa');
		expect(slugify('  Mac Ufficio (M2) ')).toBe('mac-ufficio-m2');
		expect(slugify('Città è più')).toBe('citta-e-piu');
	});
	test('a name without letters still gets a slug', () => {
		expect(slugify('!!!')).toBe('machine');
	});
});
