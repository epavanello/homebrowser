import { ORIGIN } from '$app/env/private';
import { error } from '@sveltejs/kit';
import { getMachine } from '#lib/server/machines.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params }) => {
	const machine = await getMachine(locals.user!.id, params.machine);
	if (!machine) error(404, 'Machine not found.', { code: 'NOT_FOUND' });
	return { siteUrl: ORIGIN, machine: { name: machine.name, slug: machine.slug } };
};
