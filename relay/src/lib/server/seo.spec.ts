import { describe, expect, test } from 'vitest';
import { directoryPath, isIndexable, PRIVATE_PREFIXES } from './seo.ts';

describe('indexable paths', () => {
	test('the landing and the site files are indexable', () => {
		for (const path of ['/', '/robots.txt', '/sitemap.xml', '/llms.txt'])
			expect(isIndexable(path)).toBe(true);
	});
	test('the plugin directory and its plugin pages are indexable', () => {
		for (const path of ['/directory', directoryPath('x.home-timeline'), '/directory/reddit.feed'])
			expect(isIndexable(path)).toBe(true);
	});
	test('app, auth and API pages are not', () => {
		for (const path of [
			'/machines',
			'/m/home/live',
			'/plugins',
			'/plugins/x.home-timeline',
			'/plugin-media/abc',
			'/login',
			'/consent',
			'/mcp',
			'/api/auth/x'
		])
			expect(isIndexable(path)).toBe(false);
	});
	test('only plugin names follow /directory/', () => {
		for (const path of ['/directory/', '/directory/a/b', '/directory/X.Home', '/directory/..'])
			expect(isIndexable(path)).toBe(false);
	});
	test('robots.txt never disallows the directory', () => {
		for (const prefix of PRIVATE_PREFIXES) expect('/directory'.startsWith(prefix)).toBe(false);
	});
});
