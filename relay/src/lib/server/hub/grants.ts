/**
 * Live-view grants: short, single-use tokens that open one viewer WebSocket. They are separate
 * from OAuth and from the session cookie: the chat panel (MCP App) gets one through an app-only
 * tool, the relay site through a remote function. Stored hashed, in memory, for 2 minutes.
 */
import { createHash, randomBytes } from 'node:crypto';

export type GrantVia = 'chat' | 'web';
/** A viewer of one machine, for one user */
export type Grant = { via: GrantVia; userId: string; machineId: string; expiresAt: number };

const TTL_MS = 2 * 60_000;
const holder = globalThis as typeof globalThis & { __homebrowserGrants?: Map<string, Grant> };
const grants = (holder.__homebrowserGrants ??= new Map<string, Grant>());

const hash = (token: string) => createHash('sha256').update(token).digest('base64url');

export function issueGrant(
	via: GrantVia,
	userId: string,
	machineId: string
): { token: string; expiresAt: number } {
	const now = Date.now();
	for (const [key, grant] of grants) if (grant.expiresAt < now) grants.delete(key);
	const token = randomBytes(32).toString('base64url');
	const expiresAt = now + TTL_MS;
	grants.set(hash(token), { via, userId, machineId, expiresAt });
	return { token, expiresAt };
}

/** Consumes the token: valid once, before it expires */
export function redeemGrant(token: string): Grant | null {
	const key = hash(token);
	const grant = grants.get(key);
	grants.delete(key);
	if (!grant || grant.expiresAt < Date.now()) return null;
	return grant;
}
