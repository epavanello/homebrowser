import { describe, expect, test } from 'vitest';
import { issueGrant, redeemGrant } from './grants.ts';

describe('live-view grants', () => {
	test('a grant opens one socket, once', () => {
		const { token } = issueGrant('chat');
		expect(redeemGrant(token)?.via).toBe('chat');
		expect(redeemGrant(token)).toBeNull();
	});

	test('unknown tokens are refused', () => {
		expect(redeemGrant('not-a-token')).toBeNull();
	});

	test('expired grants are refused', () => {
		const { token } = issueGrant('web');
		const realNow = Date.now;
		Date.now = () => realNow() + 3 * 60_000;
		try {
			expect(redeemGrant(token)).toBeNull();
		} finally {
			Date.now = realNow;
		}
	});
});
