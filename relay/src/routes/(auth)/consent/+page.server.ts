import { redirect } from '@sveltejs/kit';
import { brand } from '#lib/brand.ts';
import { describeClient, redirectOrigin, verifiedQuery } from '#lib/server/consent.ts';
import { getActiveMachine, getMachine, listMachines } from '#lib/server/machines.ts';
import { getSwitchRequest } from '#lib/server/mcp/index.ts';
import type { PageServerLoad } from './$types';

/**
 * Two interactions share this page (it is the OAuth `loginPage` and `consentPage`, as in
 * Toolkien):
 * - `?<signed authorization query>`: an MCP client asks for access; the user picks its machine;
 * - `?switch=<id>`: an MCP client asks to switch machine and the user confirms here.
 */
export const load: PageServerLoad = async ({ locals, url }) => {
	if (!locals.user)
		redirect(303, `/login?redirectTo=${encodeURIComponent(url.pathname + url.search)}`);
	const userId = locals.user.id;

	const switchId = url.searchParams.get('switch');
	if (switchId) {
		const request = getSwitchRequest(switchId, userId);
		if (!request) return { mode: 'switch' as const, request: null };
		const [from, to] = await Promise.all([
			request.fromMachineId ? getMachine(userId, request.fromMachineId) : null,
			getMachine(userId, request.toMachineId)
		]);
		return {
			mode: 'switch' as const,
			request: {
				id: request.id,
				status: request.status,
				clientName: request.clientName,
				from: from?.name ?? '(none)',
				to: to?.name ?? 'Unknown machine',
				expiresAt: request.expiresAt
			}
		};
	}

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
		mode: 'oauth' as const,
		oauthQuery,
		client,
		returnsTo: redirectOrigin(query),
		access: [
			`Drive the home browser you choose through ${brand.name} (pages, clicks, typing)`,
			'Ask you to take over or approve sensitive actions',
			'Stay connected until you disconnect it'
		],
		machines: ordered.map((item) => ({ value: item.id, label: `${item.name} (${item.slug})` }))
	};
};
