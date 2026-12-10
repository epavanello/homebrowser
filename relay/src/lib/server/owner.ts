/**
 * The owner (admin) account. `/setup` creates it with the owner key (`SETUP_TOKEN`), which also
 * works later as the admin's recovery sign-in when no passkey is at hand. Other people join
 * only through the admin's invitations (`#lib/server/invites.ts`). The key is compared in constant
 * time; wrong keys are rate-limited per IP (5 per 15 minutes).
 *
 * Sign-in reuses Better Auth's email-OTP plugin entirely server side: a one-time code is created
 * and redeemed in the same request (its HTTP endpoints are disabled), so the session cookie and
 * user creation follow Better Auth's normal path.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { OWNER_EMAIL, SETUP_TOKEN } from '$app/env/private';
import { error } from '@sveltejs/kit';
import { auth } from '#lib/server/auth.ts';
import { db } from '#lib/server/db/index.ts';
import { user } from '#lib/server/db/schema/index.ts';
import { checkRateLimit, peekRateLimit } from '#lib/server/rate-limit.ts';
import { record } from '#lib/server/activity.ts';

const ATTEMPTS = { limit: 5, windowMs: 15 * 60_000 };

const digest = (value: string) => createHash('sha256').update(value).digest();

export const ownerKeyConfigured = () => Boolean(SETUP_TOKEN && SETUP_TOKEN.length >= 16);

export async function ownerExists(): Promise<boolean> {
	const [row] = await db.select({ id: user.id }).from(user).limit(1);
	return Boolean(row);
}

export async function signInWithOwnerKey(input: {
	key: string;
	headers: Headers;
	ip: string;
}): Promise<void> {
	if (!ownerKeyConfigured()) {
		error(503, 'SETUP_TOKEN is not set (at least 16 characters) on the relay.', {
			code: 'UNAVAILABLE'
		});
	}
	// Only wrong keys count towards the limit
	const limitKey = `owner-key:${input.ip}`;
	const limit = peekRateLimit(limitKey, ATTEMPTS.limit, ATTEMPTS.windowMs);
	if (!limit.allowed) {
		error(429, `Too many attempts. Try again in ${Math.ceil(limit.retryAfterMs / 60_000)} min.`, {
			code: 'RATE_LIMITED'
		});
	}
	if (!timingSafeEqual(digest(input.key.trim()), digest(SETUP_TOKEN!))) {
		checkRateLimit(limitKey, ATTEMPTS.limit, ATTEMPTS.windowMs);
		await record({
			kind: 'auth',
			action: 'owner_key',
			detail: 'Wrong owner key',
			outcome: 'error'
		});
		error(400, 'That owner key is not valid.', { code: 'INVALID_INPUT' });
	}
	const otp = await auth.api.createVerificationOTP({
		body: { email: OWNER_EMAIL, type: 'sign-in' }
	});
	await auth.api.signInEmailOTP({ body: { email: OWNER_EMAIL, otp }, headers: input.headers });
	const [owner] = await db
		.select({ id: user.id })
		.from(user)
		.where(eq(user.email, OWNER_EMAIL))
		.limit(1);
	await record({
		kind: 'auth',
		action: 'owner_key',
		detail: 'Signed in with the owner key',
		userId: owner?.id
	});
}
