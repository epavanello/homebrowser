import { ORIGIN } from '$app/env/private';
import { directoryEntries } from '#lib/server/plugins/directory.ts';
import type { PageServerLoad } from './$types';

/** The public plugin directory: community plugins from the repository, nobody's data */
export const load: PageServerLoad = ({ setHeaders }) => {
	// The same for everyone; `private` because each response carries its own CSP nonce
	setHeaders({ 'cache-control': 'private, max-age=300' });
	return { origin: ORIGIN, plugins: directoryEntries() };
};
