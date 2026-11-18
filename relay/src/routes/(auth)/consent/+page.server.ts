import { redirect } from '@sveltejs/kit';
import { brand } from '#lib/brand.ts';
import { describeClient, redirectOrigin, verifiedQuery } from '#lib/server/consent.ts';
import { getActiveMachine, listMachines } from '#lib/server/machines.ts';
import type { PageServerLoad } from './$types';

/**
 * Better Auth's login and consent page for MCP clients (signed authorization query). The user
 * also picks the machine the client starts on; later changes go through `machine_switch`.
 */
export const load: PageServerLoad = async ({ locals, url }) => {
	if (!locals.user)
		redirect(303, `/login?redirectTo=${encodeURIComponent(url.pathname + url.search)}`);
	const userId = locals.user.id;

	const oauthQuery = url.search.slice(1);
	const query = await verifiedQuery(oauthQuery);
	const client = await describeClient(query.get('client_id') ?? '');
	const machines = await listMachines(userId);
	const current = await getActiveMachine(userId, client.clientId);
	// The current choice first: a native select starts on its first option
	const ordered = current
		? [current, ...machines.filter((item) => item.id !== current.id)]
		: machines;
	return {
		oauthQuery,
		client,
		returnsTo: redirectOrigin(query),
		access: [
			`Drive the browser of the machine you choose through ${brand.name} (pages, clicks, typing)`,
			'Ask you to take over or approve sensitive actions',
			'Stay connected until you disconnect it'
		],
		machines: ordered.map((item) => ({ value: item.id, label: `${item.name} (${item.slug})` }))
	};
};
