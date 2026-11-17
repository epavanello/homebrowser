import { ORIGIN } from '$app/env/private';
import { command } from '$app/server';
import { error } from '@sveltejs/kit';
import { z } from 'zod';
import { requireUser } from '#lib/server/guards.ts';
import { issueGrant } from '#lib/server/hub/index.ts';
import { getMachine } from '#lib/server/machines.ts';

/** A single-use WebSocket URL for the live page of one machine (the session proves the user) */
export const liveSocketUrl = command(z.string().max(60), async (slug) => {
	const user = requireUser();
	const machine = await getMachine(user.id, slug);
	if (!machine) error(404, 'Machine not found.', { code: 'NOT_FOUND' });
	const grant = issueGrant('web', user.id, machine.id);
	const url = new URL('/live/socket', ORIGIN);
	url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
	url.searchParams.set('grant', grant.token);
	return url.toString();
});
