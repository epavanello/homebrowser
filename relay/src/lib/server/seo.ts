/**
 * What search engines may index: the public landing and its machine-readable companions.
 * Everything else (the owner's app, sign-in, OAuth, MCP, WebSockets) is `noindex` through the
 * `X-Robots-Tag` header in hooks and disallowed in `robots.txt`.
 */
export const PUBLIC_PATHS = ['/'] as const;

/** Files about the site, indexable too */
const SITE_FILES = ['/robots.txt', '/sitemap.xml', '/llms.txt'];

/** Prefixes crawlers are asked to skip (`robots.txt`) */
export const PRIVATE_PREFIXES = [
	'/machines',
	'/m/',
	'/approvals',
	'/activity',
	'/settings',
	'/login',
	'/setup',
	'/consent',
	'/api/',
	'/mcp',
	'/.well-known/'
];

export const isIndexable = (pathname: string) =>
	(PUBLIC_PATHS as readonly string[]).includes(pathname) || SITE_FILES.includes(pathname);
