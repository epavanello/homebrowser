import { ORIGIN } from '$app/env/private';
import { directoryEntries } from '#lib/server/plugins/directory.ts';
import { directoryPath, PUBLIC_PATHS } from '#lib/server/seo.ts';
import type { RequestHandler } from './$types';

/** Every indexable page, with the same URL as its canonical link: the landing, the directory */
export const GET: RequestHandler = () => {
	const paths = [
		...PUBLIC_PATHS,
		...directoryEntries().map((plugin) => directoryPath(plugin.name))
	];
	const urls = paths.map((path) => `  <url><loc>${ORIGIN}${path}</loc></url>`).join('\n');
	return new Response(
		`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`,
		{
			headers: {
				'Content-Type': 'application/xml; charset=utf-8',
				'Cache-Control': 'public, max-age=3600'
			}
		}
	);
};
