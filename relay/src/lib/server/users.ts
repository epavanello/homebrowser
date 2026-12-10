/**
 * The people on this relay, for the admin: accounts, invitations and sign-in links.
 *
 * An invitation is a single-use link that creates a member account; a sign-in link opens an
 * existing member's account once (they lost their passkey). Both are redeemed server side with
 * the email-OTP plugin, like the owner key (`#lib/server/owner.ts`), so sessions and account
 * creation follow Better Auth's normal path and no email is ever sent. A member's address is
 * made up (`member-…@homebrowser.local`): an identifier, never shown.
 *
 * Only token hashes are stored; each link is shown once. Wrong tokens are rate-limited per IP.
 */
import { ORIGIN } from '$app/env/private';
import { error } from '@sveltejs/kit';
import { and, asc, count, desc, eq, gt, isNull } from 'drizzle-orm';
import { createHash, randomBytes } from 'node:crypto';
import { record } from '#lib/server/activity.ts';
import { auth } from '#lib/server/auth.ts';
import { db } from '#lib/server/db/index.ts';
import { invite, machine, user } from '#lib/server/db/schema/index.ts';
import { dropLink } from '#lib/server/hub/index.ts';
import { checkRateLimit, peekRateLimit } from '#lib/server/rate-limit.ts';
import { withSignup, type Role } from '#lib/server/signups.ts';

export const INVITE_TTL_MS = 7 * 24 * 60 * 60_000;
export const SIGN_IN_LINK_TTL_MS = 24 * 60 * 60_000;
const ATTEMPTS = { limit: 10, windowMs: 15 * 60_000 };

const hash = (token: string) => createHash('sha256').update(token).digest('hex');
export const inviteUrl = (token: string) => `${ORIGIN}/invite/${token}`;

export type Person = {
	id: string;
	name: string;
	role: Role;
	createdAt: Date;
	machines: number;
};

export type PendingLink = {
	id: string;
	/** `invite`: creates an account; `sign-in`: opens `userName`'s account */
	kind: 'invite' | 'sign-in';
	name: string;
	createdAt: Date;
	expiresAt: Date;
};

export async function listPeople(): Promise<Person[]> {
	const rows = await db
		.select({
			id: user.id,
			name: user.name,
			role: user.role,
			createdAt: user.createdAt,
			machines: count(machine.id)
		})
		.from(user)
		.leftJoin(machine, eq(machine.userId, user.id))
		.groupBy(user.id)
		.orderBy(asc(user.createdAt));
	return rows.map((row) => ({ ...row, role: row.role === 'admin' ? 'admin' : 'member' }));
}

/** Links not used yet and not expired, newest first */
export async function listPendingLinks(): Promise<PendingLink[]> {
	const rows = await db
		.select({
			id: invite.id,
			userId: invite.userId,
			name: invite.name,
			createdAt: invite.createdAt,
			expiresAt: invite.expiresAt
		})
		.from(invite)
		.where(and(isNull(invite.usedAt), gt(invite.expiresAt, new Date())))
		.orderBy(desc(invite.createdAt));
	return rows.map(({ userId, ...row }) => ({ ...row, kind: userId ? 'sign-in' : 'invite' }));
}

/**
 * A new link, shown once. `forUser`: a sign-in link to that member's account (not the admin's:
 * the admin has the owner key); otherwise an invitation for someone called `name`.
 */
export async function createLink(input: {
	adminId: string;
	name?: string;
	forUser?: string;
}): Promise<{ url: string; expiresAt: Date; name: string }> {
	let name = input.name?.trim() ?? '';
	if (input.forUser) {
		const [member] = await db
			.select({ name: user.name, role: user.role })
			.from(user)
			.where(eq(user.id, input.forUser))
			.limit(1);
		if (!member) error(404, 'Account not found.', { code: 'NOT_FOUND' });
		if (member.role === 'admin') {
			error(400, 'The admin signs in with a passkey or the owner key.', { code: 'INVALID_INPUT' });
		}
		name = member.name;
	}
	const token = randomBytes(24).toString('base64url');
	const expiresAt = new Date(Date.now() + (input.forUser ? SIGN_IN_LINK_TTL_MS : INVITE_TTL_MS));
	await db.insert(invite).values({
		tokenHash: hash(token),
		name,
		userId: input.forUser ?? null,
		createdBy: input.adminId,
		expiresAt
	});
	await record({
		kind: 'auth',
		action: input.forUser ? 'sign_in_link' : 'invite',
		detail: input.forUser ? `Sign-in link for ${name}` : `Invitation${name ? ` for ${name}` : ''}`,
		userId: input.adminId
	});
	return { url: inviteUrl(token), expiresAt, name };
}

export async function revokeLink(adminId: string, id: string): Promise<void> {
	const [row] = await db
		.delete(invite)
		.where(and(eq(invite.id, id), isNull(invite.usedAt)))
		.returning({ name: invite.name });
	if (!row) error(404, 'This link was already used or removed.', { code: 'NOT_FOUND' });
	await record({ kind: 'auth', action: 'invite_revoked', detail: row.name, userId: adminId });
}

/** What the link page shows before it is redeemed; null when unknown, used or expired */
export async function peekLink(
	token: string
): Promise<{ kind: 'invite' | 'sign-in'; name: string } | null> {
	if (!token || token.length > 200) return null;
	const [row] = await db
		.select({ userId: invite.userId, name: invite.name })
		.from(invite)
		.where(
			and(
				eq(invite.tokenHash, hash(token)),
				isNull(invite.usedAt),
				gt(invite.expiresAt, new Date())
			)
		)
		.limit(1);
	return row ? { kind: row.userId ? 'sign-in' : 'invite', name: row.name } : null;
}

/**
 * Redeems a link: claims it atomically (one use), then creates the member's account (an
 * invitation, named `name`) or signs the member in (a sign-in link). The session cookie is set
 * on the response by Better Auth. A failed sign-in gives the link back.
 */
export async function redeemLink(input: {
	token: string;
	name: string;
	headers: Headers;
	ip: string;
}): Promise<{ kind: 'invite' | 'sign-in' }> {
	const limitKey = `invite:${input.ip}`;
	const limit = peekRateLimit(limitKey, ATTEMPTS.limit, ATTEMPTS.windowMs);
	if (!limit.allowed) {
		error(429, `Too many attempts. Try again in ${Math.ceil(limit.retryAfterMs / 60_000)} min.`, {
			code: 'RATE_LIMITED'
		});
	}
	const [claimed] = await db
		.update(invite)
		.set({ usedAt: new Date() })
		.where(
			and(
				eq(invite.tokenHash, hash(input.token)),
				isNull(invite.usedAt),
				gt(invite.expiresAt, new Date())
			)
		)
		.returning();
	if (!claimed) {
		checkRateLimit(limitKey, ATTEMPTS.limit, ATTEMPTS.windowMs);
		error(400, 'This link is not valid: it was used, it expired or it was removed.', {
			code: 'INVALID_INPUT'
		});
	}
	try {
		if (claimed.userId) {
			const [member] = await db
				.select({ id: user.id, email: user.email, name: user.name })
				.from(user)
				.where(eq(user.id, claimed.userId))
				.limit(1);
			if (!member) throw new Error('The account no longer exists.');
			await signIn(member.email, input.headers);
			await db.update(invite).set({ usedBy: member.id }).where(eq(invite.id, claimed.id));
			await record({
				kind: 'auth',
				action: 'sign_in_link',
				detail: 'Signed in with a sign-in link',
				userId: member.id
			});
			return { kind: 'sign-in' };
		}
		const email = `member-${randomBytes(8).toString('hex')}@homebrowser.local`;
		const name = input.name.trim() || claimed.name || 'Member';
		await withSignup(email, () => signIn(email, input.headers, name));
		const [created] = await db
			.select({ id: user.id })
			.from(user)
			.where(eq(user.email, email))
			.limit(1);
		if (created) {
			await db.update(invite).set({ usedBy: created.id }).where(eq(invite.id, claimed.id));
		}
		await record({ kind: 'auth', action: 'joined', detail: `${name} joined`, userId: created?.id });
		await record({
			kind: 'auth',
			action: 'joined',
			detail: `${name} accepted the invitation`,
			userId: claimed.createdBy
		});
		return { kind: 'invite' };
	} catch (cause) {
		await db.update(invite).set({ usedAt: null }).where(eq(invite.id, claimed.id));
		throw cause;
	}
}

async function signIn(email: string, headers: Headers, name?: string): Promise<void> {
	const otp = await auth.api.createVerificationOTP({ body: { email, type: 'sign-in' } });
	await auth.api.signInEmailOTP({ body: { email, otp, ...(name ? { name } : {}) }, headers });
}

/**
 * Removes a member and everything of theirs (machines, plugins, activity, connected clients:
 * the database cascades). Their daemons are disconnected; their sessions and MCP clients stop
 * working at their next request. The admin cannot be removed.
 */
export async function removePerson(adminId: string, id: string): Promise<void> {
	const [target] = await db
		.select({ name: user.name, role: user.role })
		.from(user)
		.where(eq(user.id, id))
		.limit(1);
	if (!target) error(404, 'Account not found.', { code: 'NOT_FOUND' });
	if (target.role === 'admin') {
		error(400, 'The admin account cannot be removed.', { code: 'INVALID_INPUT' });
	}
	const machines = await db.select({ id: machine.id }).from(machine).where(eq(machine.userId, id));
	await db.delete(user).where(eq(user.id, id));
	for (const { id: machineId } of machines) dropLink(machineId);
	await record({
		kind: 'auth',
		action: 'removed',
		detail: `Removed ${target.name}`,
		userId: adminId
	});
}
