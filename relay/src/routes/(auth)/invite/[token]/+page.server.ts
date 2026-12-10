import { peekLink } from '#lib/server/users.ts';
import type { PageServerLoad } from './$types';

/** An invitation or a sign-in link from the admin: what it is for, if still valid */
export const load: PageServerLoad = async ({ params }) => ({
	token: params.token,
	link: await peekLink(params.token)
});
