import { getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';

/** The signed-in user (cookie session), or 401. Call first in remote functions. */
export function requireUser() {
	const { locals } = getRequestEvent();
	if (!locals.user) error(401, 'Sign in to continue.', { code: 'UNAUTHORIZED' });
	return locals.user;
}

/** The signed-in admin (the account made at setup), or 403. Call first in admin functions. */
export function requireAdmin() {
	const user = requireUser();
	if (user.role !== 'admin') error(403, 'Only the admin can do this.', { code: 'FORBIDDEN' });
	return user;
}
