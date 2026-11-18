import { ORIGIN } from '$app/env/private';
import { PUBLIC_PATHS } from '#lib/server/seo.ts';
import type { RequestHandler } from './$types';

/** Every indexable page, with the same URL as its canonical link */
export const GET: RequestHandler = () => {
	const urls = PUBLIC_PATHS.map((path) => `  <url><loc>${ORIGIN}${path}</loc></url>`).join('\n');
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
