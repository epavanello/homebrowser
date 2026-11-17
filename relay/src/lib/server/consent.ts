/**
 * The OAuth consent screen for MCP clients (`/consent`), from Toolkien. Better Auth sends the
 * browser here both to sign in and to consent; the signed authorization query is verified
 * before anything is shown. Dynamic-registration names are self-asserted: the page says so.
 */
import { verifyOAuthQueryParams } from '@better-auth/oauth-provider';
import { error } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { record } from '#lib/server/activity.ts';
import { auth } from '#lib/server/auth.ts';
import { db } from '#lib/server/db/index.ts';
import { oauthClient } from '#lib/server/db/schema/index.ts';
import { applySwitch } from '#lib/server/mcp/index.ts';

export async function verifiedQuery(query: string): Promise<URLSearchParams> {
	const { secret } = await auth.$context;
	if (!query || !(await verifyOAuthQueryParams(query, secret))) {
		error(400, 'This authorization request is invalid or expired. Start again from your client.', {
			code: 'INVALID_INPUT'
		});
	}
	return new URLSearchParams(query);
}

export async function describeClient(clientId: string) {
	const [row] = await db
		.select({ name: oauthClient.name, uri: oauthClient.uri })
		.from(oauthClient)
		.where(eq(oauthClient.clientId, clientId))
		.limit(1);
	if (!row) error(404, 'Unknown client.', { code: 'NOT_FOUND' });
	return { clientId, name: row.name?.trim() || 'Unnamed MCP client', homepage: row.uri ?? null };
}

export function redirectOrigin(query: URLSearchParams): string | null {
	try {
		return new URL(query.get('redirect_uri') ?? '').origin;
	} catch {
		return null;
	}
}

/**
 * Allows or denies the client. On "Allow" the chosen machine becomes the client's active one
 * before the code is issued, so its first request already lands there.
 */
export async function decideConsent(input: {
	request: Request;
	userId: string;
	oauthQuery: string;
	accept: boolean;
	machineId: string | null;
}) {
	const { request, oauthQuery, accept } = input;
	const query = await verifiedQuery(oauthQuery);
	const clientId = query.get('client_id') ?? '';
	if (accept && input.machineId) {
		const client = await describeClient(clientId);
		await applySwitch(
			{ userId: input.userId, clientId, clientName: client.name },
			input.machineId,
			'consent'
		);
	}
	const result = (await auth.api.oauth2Consent({
		body: { accept, oauth_query: oauthQuery },
		headers: request.headers
	})) as { url: string };
	await record({
		kind: 'auth',
		action: accept ? 'client_connected' : 'client_denied',
		detail: clientId,
		userId: input.userId
	});
	return result;
}
