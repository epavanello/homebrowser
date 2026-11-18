import { ORIGIN } from '$app/env/private';
import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

/** The public landing; the owner, signed in, goes straight to the machines */
export const load: PageServerLoad = ({ locals, setHeaders }) => {
	if (locals.user) redirect(303, '/machines');
	// Identical for every signed-out visitor: the browser may reuse it for a few minutes.
	// `private` (each response carries its own CSP nonce); `Vary: Cookie` refetches once signed in
	setHeaders({ 'cache-control': 'private, max-age=300', vary: 'Cookie' });
	return { origin: ORIGIN };
};
