/**
 * MCP server public API: `/mcp` endpoint (OAuth bearer, stateless Streamable HTTP).
 */
import { createHash, randomBytes } from 'node:crypto';
import { requireMcpAuth } from '@better-auth/mcp';
import { dev } from '$app/env';
import { BETTER_AUTH_SECRET, ORIGIN } from '$app/env/private';
import { createMcpHandler, type AuthInfo } from '@modelcontextprotocol/server';
import { eq } from 'drizzle-orm';
import { auth, MCP_RESOURCE } from '#lib/server/auth.ts';
import { hasLiveGrant } from '#lib/server/clients.ts';
import { db } from '#lib/server/db/index.ts';
import { oauthClient } from '#lib/server/db/schema/index.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { drainOnCancel, withoutClientAbort } from './client-detach.ts';
import { createMcpEndpoint, originPolicy, type McpRequestContext } from './endpoint.ts';
import { createBrowserServer } from './server.ts';

export { methodNotAllowed } from './endpoint.ts';
export { serveWellKnown } from './well-known.ts';
export { applySwitch, decideSwitchRequest, getSwitchRequest } from './switch.ts';

const IDENTITY_KEY = 'homebrowser';

/** HMAC key for multi-round-trip `requestState`, derived from the auth secret */
const stateKey: Uint8Array = BETTER_AUTH_SECRET
	? createHash('sha256').update(`homebrowser:mcp:request-state\0${BETTER_AUTH_SECRET}`).digest()
	: randomBytes(32);

const handler = createMcpHandler(
	({ era, authInfo }) => {
		const request = authInfo?.extra?.[IDENTITY_KEY] as McpRequestContext | undefined;
		if (!request) throw new Error('MCP request without a verified identity');
		return createBrowserServer({ era, request, stateKey });
	},
	{
		legacy: 'stateless',
		onerror: (error) => console.error(`[mcp] ${error.name}${dev ? `: ${error.message}` : ''}`)
	}
);

async function handle(request: Request, ctx: McpRequestContext): Promise<Response> {
	const authInfo: AuthInfo = {
		token: 'verified',
		clientId: ctx.clientId,
		scopes: [],
		extra: { [IDENTITY_KEY]: ctx }
	};
	const response = await handler.fetch(withoutClientAbort(request), { authInfo });
	return new Response(drainOnCancel(response.body), {
		status: response.status,
		headers: response.headers
	});
}

const clientCache = new Map<
	string,
	{ at: number; value: { name: string | null; disabled: boolean } | null }
>();

async function loadClient(clientId: string) {
	const cached = clientCache.get(clientId);
	if (cached && Date.now() - cached.at < 60_000) return cached.value;
	const [row] = await db
		.select({ name: oauthClient.name, disabled: oauthClient.disabled })
		.from(oauthClient)
		.where(eq(oauthClient.clientId, clientId))
		.limit(1);
	const value = row ? { name: row.name, disabled: !!row.disabled } : null;
	clientCache.set(clientId, { at: Date.now(), value });
	return value;
}

export const mcpEndpoint = createMcpEndpoint({
	handle,
	verify: (request, next) =>
		requireMcpAuth(auth, (verified, claims) => next(verified, claims), { resource: MCP_RESOURCE })(
			request
		),
	loadClient,
	hasLiveGrant,
	resourceMetadataUrl: `${ORIGIN}/.well-known/oauth-protected-resource/mcp`,
	checkRateLimit,
	isAllowedOrigin: originPolicy(ORIGIN, dev)
});
