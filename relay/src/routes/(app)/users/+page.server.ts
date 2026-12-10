import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

/** The admin's page; members have nothing to see here */
export const load: PageServerLoad = async ({ parent }) => {
	const { role } = await parent();
	if (role !== 'admin') redirect(303, '/machines');
};
