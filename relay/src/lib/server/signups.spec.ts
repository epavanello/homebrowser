import { describe, expect, test } from 'vitest';
import { signupRole, withSignup } from './signups.ts';

const owner = 'owner@homebrowser.local';

describe('who may get an account', () => {
	test('the first account is the admin, only with the owner address', () => {
		expect(signupRole({ email: owner, ownerEmail: owner, firstAccount: true })).toBe('admin');
		expect(signupRole({ email: 'x@y.z', ownerEmail: owner, firstAccount: true })).toBeNull();
	});

	test('after that, nobody signs up on their own, not even with the owner address', () => {
		expect(signupRole({ email: owner, ownerEmail: owner, firstAccount: false })).toBeNull();
		expect(signupRole({ email: 'x@y.z', ownerEmail: owner, firstAccount: false })).toBeNull();
	});

	test('an invitation being redeemed allows exactly its address, as a member, while it runs', async () => {
		const email = 'member-1@homebrowser.local';
		const during = await withSignup(email, async () => ({
			it: signupRole({ email: email.toUpperCase(), ownerEmail: owner, firstAccount: false }),
			other: signupRole({
				email: 'member-2@homebrowser.local',
				ownerEmail: owner,
				firstAccount: false
			})
		}));
		expect(during).toEqual({ it: 'member', other: null });
		expect(signupRole({ email, ownerEmail: owner, firstAccount: false })).toBeNull();
	});

	test('a failed redemption does not leave the address open', async () => {
		const email = 'member-3@homebrowser.local';
		await expect(
			withSignup(email, async () => {
				throw new Error('sign-in failed');
			})
		).rejects.toThrow('sign-in failed');
		expect(signupRole({ email, ownerEmail: owner, firstAccount: false })).toBeNull();
	});
});
