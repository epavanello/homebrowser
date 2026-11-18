import { describe, expect, test } from 'vitest';
import { isIndexable } from './seo.ts';

describe('indexable paths', () => {
	test('the landing and the site files are indexable', () => {
		for (const path of ['/', '/robots.txt', '/sitemap.xml', '/llms.txt'])
			expect(isIndexable(path)).toBe(true);
	});
	test('app, auth and API pages are not', () => {
		for (const path of ['/machines', '/m/home/live', '/login', '/consent', '/mcp', '/api/auth/x'])
			expect(isIndexable(path)).toBe(false);
	});
});
