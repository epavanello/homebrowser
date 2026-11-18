import { ORIGIN } from '$app/env/private';
import { PRIVATE_PREFIXES } from '#lib/server/seo.ts';
import type { RequestHandler } from './$types';

/** The landing is open to crawlers; the owner's app, sign-in, OAuth and MCP are not */
export const GET: RequestHandler = () =>
	new Response(
		[
			'User-agent: *',
			'Allow: /',
			...PRIVATE_PREFIXES.map((path) => `Disallow: ${path}`),
			'',
			`Sitemap: ${ORIGIN}/sitemap.xml`,
			''
		].join('\n'),
		{
			headers: {
				'Content-Type': 'text/plain; charset=utf-8',
				'Cache-Control': 'public, max-age=86400'
			}
		}
	);
