/**
 * What search engines may index: the public landing, the community plugin directory and their
 * machine-readable companions. Everything else (the owner's app, sign-in, OAuth, MCP,
 * WebSockets) is `noindex` through the `X-Robots-Tag` header in hooks and disallowed in
 * `robots.txt`.
 */
export const PUBLIC_PATHS = ['/', '/directory'] as const;

/** The page of one community plugin in the public directory */
export const directoryPath = (name: string) => `/directory/${name}`;

/** `/directory/<name>`, with a plugin name's characters (`#lib/plugins/manifest.ts`) */
const DIRECTORY_PAGE = /^\/directory\/[a-z0-9]+(?:[._-][a-z0-9]+)*$/;

/** Files about the site, indexable too */
const SITE_FILES = ['/robots.txt', '/sitemap.xml', '/llms.txt'];

/** Prefixes crawlers are asked to skip (`robots.txt`) */
export const PRIVATE_PREFIXES = [
	'/machines',
	'/m/',
	'/plugins',
	'/plugin-media',
	'/staged/',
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
	(PUBLIC_PATHS as readonly string[]).includes(pathname) ||
	SITE_FILES.includes(pathname) ||
	DIRECTORY_PAGE.test(pathname);
