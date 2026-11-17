import { ORIGIN } from '$app/env/private';
import { command } from '$app/server';
import { requireUser } from '#lib/server/guards.ts';
import { issueGrant } from '#lib/server/hub/index.ts';

/** A single-use WebSocket URL for the live page (the cookie session proves the owner) */
export const liveSocketUrl = command(async () => {
	requireUser();
	const grant = issueGrant('web');
	const url = new URL('/live/socket', ORIGIN);
	url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
	url.searchParams.set('grant', grant.token);
	return url.toString();
});
