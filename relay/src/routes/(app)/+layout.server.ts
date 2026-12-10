import { redirect } from '@sveltejs/kit';
import type { LayoutServerLoad } from './$types';

/** Everything here is the signed-in user's own: signed-out visitors go through login and back */
export const load: LayoutServerLoad = ({ locals, url }) => {
	if (!locals.user)
		redirect(303, `/login?redirectTo=${encodeURIComponent(url.pathname + url.search)}`);
	return { email: locals.user.email, role: locals.user.role === 'admin' ? 'admin' : 'member' };
};
