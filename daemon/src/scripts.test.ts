import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateChain } from './locators.ts';
import { AUTH_PATH, normalizeHosts, recordable, scrubUrl } from './scripts.ts';

test('locator chains: Playwright builders and refinements pass, typed', () => {
	const chain = validateChain([
		['getByRole', 'article', { name: 'Post', exact: true }],
		['filter', { hasText: 'hello' }],
		['locator', '[data-testid="tweetText"]'],
		['nth', 2]
	]);
	assert.equal(chain.length, 4);
	assert.deepEqual(chain[0], ['getByRole', 'article', { name: 'Post', exact: true }]);
});

test('locator chains: anything outside the list is refused', () => {
	assert.throws(() => validateChain([['evaluate', '() => 1']]), /not available/);
	assert.throws(() => validateChain([['frameLocator', 'iframe']]), /not available/);
	assert.throws(
		() => validateChain([['locator', 'iframe >> internal:control=enter-frame']]),
		/internal/
	);
	assert.throws(() => validateChain([['first']]), /not of the page/);
	assert.throws(() => validateChain([]), /chain of 1/);
	assert.throws(() => validateChain([['getByRole', 'button', { hasText: 'x' }]]), /not supported/);
	assert.throws(() => validateChain([['getByText', { source: 'a.*' }]]), /regular expressions/);
	assert.throws(() => validateChain([['getByRole', 'Button Role']]), /ARIA role/);
	assert.throws(
		() =>
			validateChain([
				['locator', 'a'],
				['nth', 1.5]
			]),
		/integer/
	);
});

test('hosts: a run declares real host names; *.x.com covers subdomains', () => {
	assert.deepEqual(normalizeHosts(['X.com', '*.twimg.com']), ['x.com', 'twimg.com']);
	assert.throws(() => normalizeHosts([]), /1 to/);
	assert.throws(() => normalizeHosts(['https://x.com/home']), /not a host/);
	assert.throws(() => normalizeHosts(new Array(11).fill('x.com')), /1 to/);
});

test('responses: only fetch/XHR of the run hosts, never auth endpoints', () => {
	const hosts = ['x.com'];
	assert.ok(recordable('https://x.com/i/api/graphql/abc/HomeTimeline?x=1', 'fetch', hosts));
	assert.ok(recordable('https://api.x.com/1.1/timeline.json', 'xhr', hosts));
	assert.ok(!recordable('https://x.com/home', 'document', hosts));
	assert.ok(!recordable('https://evil.com/x.com', 'fetch', hosts));
	assert.ok(!recordable('https://api.x.com/oauth2/token', 'fetch', hosts));
	assert.ok(!recordable('https://x.com/i/api/1.1/account/login_verification', 'xhr', hosts));
	assert.ok(!recordable('https://x.com/sessions', 'fetch', hosts));
	// Words that merely contain "auth" are fine
	assert.ok(!AUTH_PATH.test('/author/42/posts'));
	assert.ok(AUTH_PATH.test('/api/auth/refresh'));
});

test('recorded URLs: credential-like query values are blanked, the rest kept', () => {
	const url = scrubUrl('https://x.com/api?cursor=abc&access_token=SECRET&keyword=cats');
	assert.ok(url.includes('cursor=abc'));
	assert.ok(url.includes('keyword=cats'));
	assert.ok(!url.includes('SECRET'));
});
