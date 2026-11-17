import { core } from '#lib/server/hub/core.ts';
import type { RequestHandler } from './$types';

/** Container health check: how many daemons are connected, nothing more */
export const GET: RequestHandler = () => {
	const online = [...core.links.values()].filter((link) => link.status.online).length;
	return Response.json({ ok: true, daemonsOnline: online });
};
