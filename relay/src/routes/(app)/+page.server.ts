import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

/** Home is the machines list */
export const load: PageServerLoad = () => redirect(303, '/machines');
