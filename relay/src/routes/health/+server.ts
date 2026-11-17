import { daemon } from '#lib/server/hub/index.ts';
import type { RequestHandler } from './$types';

/** Container health check; says whether the home daemon is connected, nothing more */
export const GET: RequestHandler = () =>
	Response.json({ ok: true, daemon: daemon.status.online ? 'online' : 'offline' });
