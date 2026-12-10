/**
 * The `/mcp` HTTP pipeline:
 * 1. POST only (stateless server: GET/DELETE answer 405).
 * 2. Origin validation (DNS rebinding): a browser `Origin` must be ours.
 * 3. Rate limit per IP, before any token work.
 * 4. Bearer token: signature, issuer, expiry, `aud = ${ORIGIN}/mcp` (Better Auth
 *    `requireMcpAuth`); failures get the RFC 9728 `WWW-Authenticate` challenge.
 * 5. The client is known, not disabled, and still granted (the owner can disconnect it).
 * 6. Rate limit per account, so one person's agents cannot crowd out the others.
 * 7. The MCP handler, with the client name for the activity log.
 *
 * Cookies are never read here (the hooks skip sessions on `/mcp`).
 */
export type AccessTokenClaims = { sub?: unknown; azp?: unknown; scope?: unknown };

export type McpRequestContext = {
	userId: string;
	clientId: string;
	clientName: string | null;
};

export type McpEndpointDeps = {
	handle: (request: Request, ctx: McpRequestContext) => Promise<Response>;
	verify: (
		request: Request,
		next: (request: Request, claims: AccessTokenClaims) => Promise<Response>
	) => Promise<Response>;
	loadClient: (clientId: string) => Promise<{ name: string | null; disabled: boolean } | null>;
	/** The owner still grants the client access (consent or live refresh token) */
	hasLiveGrant: (userId: string, clientId: string) => Promise<boolean>;
	resourceMetadataUrl: string;
	checkRateLimit: (
		key: string,
		limit: number,
		windowMs: number
	) => { allowed: boolean; retryAfterMs: number };
	isAllowedOrigin: (origin: string) => boolean;
};

const WINDOW_MS = 60_000;
export const MCP_REQUESTS_PER_MIN = 300;
export const MCP_REQUESTS_PER_USER_PER_MIN = 240;

export function jsonRpcError(
	status: number,
	message: string,
	headers: Record<string, string> = {}
): Response {
	return new Response(
		JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32000, message } }),
		{
			status,
			headers: { 'Content-Type': 'application/json', ...headers }
		}
	);
}

export const methodNotAllowed = () =>
	new Response(null, { status: 405, headers: { Allow: 'POST' } });

export function createMcpEndpoint(deps: McpEndpointDeps) {
	return async (request: Request, meta: { clientAddress: string }): Promise<Response> => {
		if (request.method !== 'POST') return methodNotAllowed();
		const origin = request.headers.get('origin');
		if (origin && !deps.isAllowedOrigin(origin)) return jsonRpcError(403, 'Origin not allowed.');

		const byIp = deps.checkRateLimit(
			`mcp:ip:${meta.clientAddress}`,
			MCP_REQUESTS_PER_MIN,
			WINDOW_MS
		);
		if (!byIp.allowed) {
			return jsonRpcError(429, 'Too many requests. Slow down and retry shortly.', {
				'Retry-After': String(Math.max(1, Math.ceil(byIp.retryAfterMs / 1000)))
			});
		}

		return deps.verify(request, async (verified, claims) => {
			const userId = typeof claims.sub === 'string' ? claims.sub : null;
			const clientId = typeof claims.azp === 'string' ? claims.azp : null;
			if (!userId || !clientId) return jsonRpcError(401, 'Access token is not bound to a user.');
			const [client, granted] = await Promise.all([
				deps.loadClient(clientId),
				deps.hasLiveGrant(userId, clientId)
			]);
			if (!client || client.disabled) return jsonRpcError(403, 'This MCP client is disabled.');
			if (!granted) {
				return jsonRpcError(401, 'This client was disconnected. Sign in again to reconnect it.', {
					'WWW-Authenticate': `Bearer error="invalid_token", error_description="The owner disconnected this client", resource_metadata="${deps.resourceMetadataUrl}"`
				});
			}
			const byUser = deps.checkRateLimit(
				`mcp:user:${userId}`,
				MCP_REQUESTS_PER_USER_PER_MIN,
				WINDOW_MS
			);
			if (!byUser.allowed) {
				return jsonRpcError(
					429,
					'Too many requests for this account. Slow down and retry shortly.',
					{
						'Retry-After': String(Math.max(1, Math.ceil(byUser.retryAfterMs / 1000)))
					}
				);
			}
			return deps.handle(verified, { userId, clientId, clientName: client.name });
		});
	};
}

/** Same-origin only, plus loopback origins in development (MCP Inspector) */
export function originPolicy(appOrigin: string, dev: boolean) {
	return (origin: string) => {
		if (origin === appOrigin) return true;
		if (!dev) return false;
		try {
			const { hostname } = new URL(origin);
			return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
		} catch {
			return false;
		}
	};
}
