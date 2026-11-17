import { redirect } from '@sveltejs/kit';
import { brand } from '#lib/brand.ts';
import { describeClient, redirectOrigin, verifiedQuery } from '#lib/server/consent.ts';
import type { PageServerLoad } from './$types';

/** Better Auth's login and consent page for MCP clients (signed authorization query) */
export const load: PageServerLoad = async ({ locals, url }) => {
	if (!locals.user)
		redirect(303, `/login?redirectTo=${encodeURIComponent(url.pathname + url.search)}`);
	const oauthQuery = url.search.slice(1);
	const query = await verifiedQuery(oauthQuery);
	const client = await describeClient(query.get('client_id') ?? '');
	return {
		oauthQuery,
		client,
		returnsTo: redirectOrigin(query),
		access: [
			`Drive your home browser through ${brand.name} (pages, clicks, typing)`,
			'Ask you to take over or approve sensitive actions',
			'Stay connected until you disconnect it'
		]
	};
};
