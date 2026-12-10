import { defineEnvVars } from '@sveltejs/kit/env';

/**
 * Coolify writes the container port into its generated URL (`https://host:3000`, from the
 * domain field `https://host:3000`), but the public site is on 443. An https origin never keeps
 * port 3000. Same rule as `server.js`, which fixes it for adapter-node.
 */
const publicOrigin = (value: string) =>
	value.replace(/\/+$/, '').replace(/^(https:\/\/[^/:]+):3000$/, '$1');

/** Optional string: unset and empty both become `undefined` */
const optional = (value: string | undefined) => (value?.trim() ? value.trim() : undefined);

const positiveInt = (fallback: number) => (value: string | undefined) => {
	if (!value?.trim()) return fallback;
	const parsed = Number(value);
	if (!Number.isInteger(parsed) || parsed <= 0) throw new Error(`Expected a positive integer`);
	return parsed;
};

const flag = (fallback: boolean) => (value: string | undefined) => {
	const text = value?.trim().toLowerCase();
	if (!text) return fallback;
	return ['1', 'true', 'yes', 'on'].includes(text);
};

/**
 * Every environment variable the relay reads. Values come from Coolify in production and from
 * `.env` locally; nothing secret lives in the repo. Import them from `$app/env/private`.
 */
export const variables = defineEnvVars({
	ORIGIN: {
		description:
			'Public origin of the relay, without trailing slash (e.g. `https://browser.example.com`). Also the OAuth issuer and the base of the MCP resource `${ORIGIN}/mcp`.',
		schema: (value) => publicOrigin(value?.trim() || 'http://localhost:5173')
	},
	DATABASE_URL: {
		description:
			'libSQL URL. Default `file:/data/relay.db` in the container (a volume), `file:local.db` locally.',
		schema: (value) => value?.trim() || 'file:local.db'
	},
	DATABASE_AUTH_TOKEN: {
		description: 'Turso auth token, only when `DATABASE_URL` is a remote `libsql://` URL.',
		schema: optional
	},
	BETTER_AUTH_SECRET: {
		description:
			'Secret that signs sessions and tokens: at least 32 random characters (`openssl rand -base64 32`).',
		schema: optional
	},
	SETUP_TOKEN: {
		description:
			'Owner key: creates the owner (admin) account on first visit to `/setup`, and later signs the admin in when no passkey is at hand (recovery). Keep it in a password manager (`openssl rand -base64 24`).',
		schema: optional
	},
	OWNER_EMAIL: {
		description: 'Email of the owner (admin) account (an identifier only: no email is ever sent).',
		schema: (value) => value?.trim().toLowerCase() || 'owner@homebrowser.local'
	},
	APPROVALS_IN_CHAT: {
		description:
			'`true` (default): sensitive actions can be approved inside the chat (MCP App panel). `false`: only on the relay site, signed in with a passkey.',
		schema: flag(true)
	},
	APPROVAL_TTL_MINUTES: {
		description: 'How long an approval request waits for the owner before it expires (default 10).',
		schema: positiveInt(10)
	},
	RUNNER_URL: {
		description:
			'Script runner for plugins (`http://runner:8787` in `compose.relay.yml`): the sandbox that runs plugin code. Unset: the plugin tools say plugins are not set up.',
		schema: optional
	},
	RUNNER_SHARED_SECRET: {
		description:
			'Shared secret of the script runner (at least 32 characters, `openssl rand -hex 32`); the same value is set on the runner.',
		schema: optional
	},
	SCRIPT_TIMEOUT_SECONDS: {
		description: 'Longest a plugin or script may run, in seconds (default 120).',
		schema: positiveInt(120)
	},
	SCRIPT_MAX_CALLS: {
		description:
			'Most browser calls one plugin run may make (default 1000): each Playwright call is one.',
		schema: positiveInt(1000)
	},
	HUMAN_CONTROL_SECONDS: {
		description:
			'After the owner touches the live view, agent actions wait this many seconds (default 8): the human always has the wheel.',
		schema: positiveInt(8)
	}
});
