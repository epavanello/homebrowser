/**
 * Accounts are never created from a request on their own: the first one at `/setup` (the owner
 * key), the others only while an invitation is being redeemed (`#lib/server/invites.ts`), which
 * lists the new account's address here for the duration of the sign-in. Better Auth's user
 * creation hook (`#lib/server/auth.ts`) checks it. No imports: both sides load this module.
 */

export type Role = 'admin' | 'member';

const expected = new Set<string>();

/** Runs `create` with `email` allowed to become a new account */
export async function withSignup<T>(email: string, create: () => Promise<T>): Promise<T> {
	const key = email.toLowerCase();
	expected.add(key);
	try {
		return await create();
	} finally {
		expected.delete(key);
	}
}

/**
 * Whether an account may be created for `email`, and with which role: the very first account
 * (the configured owner address) is the admin; later ones only through an invitation.
 */
export function signupRole(input: {
	email: string;
	ownerEmail: string;
	firstAccount: boolean;
}): Role | null {
	const email = input.email.toLowerCase();
	if (input.firstAccount) return email === input.ownerEmail ? 'admin' : null;
	return expected.has(email) ? 'member' : null;
}
