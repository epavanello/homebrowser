import { building, dev } from '$app/env';
import { BETTER_AUTH_SECRET, ORIGIN, OWNER_EMAIL } from '$app/env/private';
import { getRequestEvent } from '$app/server';
import { mcp } from '@better-auth/mcp';
import { passkey } from '@better-auth/passkey';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError } from 'better-auth/api';
import { betterAuth } from 'better-auth/minimal';
import { emailOTP, jwt } from 'better-auth/plugins';
import { sveltekitCookies } from 'better-auth/svelte-kit';
import { brand } from '#lib/brand.ts';
import { db } from '#lib/server/db/index.ts';
import { user as userTable } from '#lib/server/db/schema/index.ts';

if (!building && !dev && !BETTER_AUTH_SECRET) throw new Error('BETTER_AUTH_SECRET is not set');

/** The MCP protected resource: access tokens are audience-bound to it (RFC 8707) */
export const MCP_RESOURCE = `${ORIGIN}/mcp`;

/**
 * The relay has exactly one account, the owner's. It is created by `/setup` with the owner key
 * (`SETUP_TOKEN`); afterwards sign-in is a passkey, or the owner key again as recovery. Both go
 * through the email-OTP plugin server side (`#lib/server/owner.ts`): no email is ever sent and
 * its HTTP endpoints are disabled.
 */
const SERVER_ONLY_PATHS = [
	'/sign-in/email-otp',
	'/email-otp/send-verification-otp',
	'/email-otp/check-verification-otp',
	'/email-otp/verify-email',
	'/email-otp/request-password-reset',
	'/forget-password/email-otp',
	'/email-otp/reset-password',
	'/email-otp/request-email-change',
	'/email-otp/change-email'
];

const ACCESS_TOKEN_TTL_SECONDS = 15 * 60;
const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;

export const auth = betterAuth({
	appName: brand.name,
	baseURL: ORIGIN,
	secret: building ? crypto.randomUUID() + crypto.randomUUID() : BETTER_AUTH_SECRET,
	trustedOrigins: [ORIGIN],
	disabledPaths: SERVER_ONLY_PATHS,
	// Behind Traefik the socket address is the proxy's; it overwrites X-Real-IP with the client
	advanced: { ipAddress: { ipAddressHeaders: ['x-real-ip'] } },
	database: drizzleAdapter(db, { provider: 'sqlite' }),
	emailAndPassword: { enabled: false },
	session: { expiresIn: 30 * 24 * 60 * 60, updateAge: 24 * 60 * 60 },
	databaseHooks: {
		user: {
			create: {
				// One owner, with the configured address: nobody else can ever sign up
				before: async (user) => {
					if (user.email.toLowerCase() !== OWNER_EMAIL) {
						throw new APIError('FORBIDDEN', { message: 'Sign-up is closed.' });
					}
					const [existing] = await db.select({ id: userTable.id }).from(userTable).limit(1);
					if (existing) throw new APIError('FORBIDDEN', { message: 'Sign-up is closed.' });
					return { data: { ...user, name: user.name?.trim() || 'Owner' } };
				}
			}
		}
	},
	plugins: [
		passkey({ rpID: new URL(ORIGIN).hostname, rpName: brand.name, origin: ORIGIN }),
		emailOTP({
			otpLength: 8,
			expiresIn: 60,
			storeOTP: 'hashed',
			allowedAttempts: 1,
			// Never called: codes are created and redeemed server side in the same request
			sendVerificationOTP: async () => {
				throw new Error('No email is sent');
			}
		}),
		jwt(),
		/**
		 * OAuth 2.1 authorization server for MCP clients (Claude, Claude Code, …), copied from
		 * Toolkien: PKCE S256 required, audience-bound tokens, rotating refresh tokens with reuse
		 * detection, dynamic client registration (what claude.ai custom connectors use).
		 */
		mcp({
			loginPage: '/consent',
			consentPage: '/consent',
			resource: MCP_RESOURCE,
			resources: [
				{
					identifier: MCP_RESOURCE,
					name: brand.name,
					accessTokenTtl: ACCESS_TOKEN_TTL_SECONDS,
					refreshTokenTtl: REFRESH_TOKEN_TTL_SECONDS
				}
			],
			resourceSeedMode: 'overwrite',
			enforcePerClientResources: true,
			scopes: ['openid', 'profile', 'email', 'offline_access'],
			grantTypes: ['authorization_code', 'refresh_token'],
			accessTokenExpiresIn: ACCESS_TOKEN_TTL_SECONDS,
			refreshTokenExpiresIn: REFRESH_TOKEN_TTL_SECONDS,
			refreshTokenReuseInterval: 30,
			codeExpiresIn: 5 * 60,
			allowDynamicClientRegistration: true,
			allowUnauthenticatedClientRegistration: true,
			clientRegistrationRequirePKCE: true,
			clientRegistrationDefaultApplicationType: 'infer'
		}),
		sveltekitCookies(getRequestEvent) // must stay the last plugin
	]
});

export type AuthSession = typeof auth.$Infer.Session;
export type AuthUser = AuthSession['user'];
