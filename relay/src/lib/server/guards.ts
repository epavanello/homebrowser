import { getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';

/** The signed-in owner (cookie session), or 401. Call first in remote functions. */
export function requireUser() {
	const { locals } = getRequestEvent();
	if (!locals.user) error(401, 'Sign in to continue.', { code: 'UNAUTHORIZED' });
	return locals.user;
}
