/**
 * MCP clients the owner connected (Claude, Claude Code, …): list and disconnect. Access tokens
 * are JWTs verified offline, so `/mcp` also checks `hasLiveGrant` on every request: a
 * disconnect takes effect immediately, not when the token expires.
 */
import { and, desc, eq, gt, isNull } from 'drizzle-orm';
import { record } from '#lib/server/activity.ts';
import { db } from '#lib/server/db/index.ts';
import {
	oauthAccessToken,
	oauthClient,
	oauthConsent,
	oauthRefreshToken
} from '#lib/server/db/schema/index.ts';

export type ConnectedClient = { clientId: string; name: string; connectedAt: Date };

export async function listClients(userId: string): Promise<ConnectedClient[]> {
	const rows = await db
		.select({
			clientId: oauthConsent.clientId,
			createdAt: oauthConsent.createdAt,
			name: oauthClient.name
		})
		.from(oauthConsent)
		.leftJoin(oauthClient, eq(oauthClient.clientId, oauthConsent.clientId))
		.where(eq(oauthConsent.userId, userId))
		.orderBy(desc(oauthConsent.createdAt));
	return rows.map((row) => ({
		clientId: row.clientId,
		name: row.name?.trim() || 'Unnamed MCP client',
		connectedAt: row.createdAt
	}));
}

export async function hasLiveGrant(userId: string, clientId: string): Promise<boolean> {
	const [consent] = await db
		.select({ id: oauthConsent.id })
		.from(oauthConsent)
		.where(and(eq(oauthConsent.userId, userId), eq(oauthConsent.clientId, clientId)))
		.limit(1);
	if (consent) return true;
	const [refresh] = await db
		.select({ id: oauthRefreshToken.id })
		.from(oauthRefreshToken)
		.where(
			and(
				eq(oauthRefreshToken.userId, userId),
				eq(oauthRefreshToken.clientId, clientId),
				isNull(oauthRefreshToken.revoked),
				gt(oauthRefreshToken.expiresAt, new Date())
			)
		)
		.limit(1);
	return Boolean(refresh);
}

export async function disconnectClient(userId: string, clientId: string): Promise<void> {
	const now = new Date();
	await db.batch([
		db
			.delete(oauthConsent)
			.where(and(eq(oauthConsent.userId, userId), eq(oauthConsent.clientId, clientId))),
		db
			.update(oauthRefreshToken)
			.set({ revoked: now })
			.where(and(eq(oauthRefreshToken.userId, userId), eq(oauthRefreshToken.clientId, clientId))),
		db
			.update(oauthAccessToken)
			.set({ revoked: now })
			.where(and(eq(oauthAccessToken.userId, userId), eq(oauthAccessToken.clientId, clientId)))
	]);
	await record({ kind: 'auth', action: 'client_disconnected', detail: clientId, userId });
}
