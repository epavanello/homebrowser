import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

/** Setup happens once: with an owner, this is the login page */
export const load: PageServerLoad = async ({ parent, url }) => {
	const { hasOwner } = await parent();
	if (hasOwner) redirect(303, `/login${url.search}`);
};
