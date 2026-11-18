import { ORIGIN } from '$app/env/private';
import { error } from '@sveltejs/kit';
import { directoryPlugin } from '#lib/server/plugins/directory.ts';
import type { PageServerLoad } from './$types';

/** One community plugin's public page: its example drawn as in the chat, its code, its schemas */
export const load: PageServerLoad = async ({ params, setHeaders }) => {
	const plugin = await directoryPlugin(params.name);
	if (!plugin) error(404, 'This plugin is not in the directory.', { code: 'NOT_FOUND' });
	setHeaders({ 'cache-control': 'private, max-age=300' });
	return { origin: ORIGIN, plugin };
};
