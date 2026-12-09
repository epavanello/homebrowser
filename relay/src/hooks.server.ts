import { building, dev } from '$app/env';
import {
	sequence,
	type Handle,
	type HandleServerError,
	type ServerInit
} from '@sveltejs/kit/hooks';
import { svelteKitHandler } from 'better-auth/svelte-kit';
import { isErrorCode } from '#lib/core/errors.ts';
import { pruneActivity } from '#lib/server/activity.ts';
import { auth } from '#lib/server/auth.ts';
// Registers the WebSocket upgrade handler (`server.js` and the dev plugin call it)
import '#lib/server/hub/index.ts';
// Registers the staged-file PUT handler (`server.js` calls it) and expires staged files
import { sweep } from '#lib/server/staged.ts';
import { isBearerOnlyPath, isCrossSiteFormRequest, securityHeaders } from '#lib/server/security.ts';
import { isIndexable } from '#lib/server/seo.ts';
import { relayVersionText } from '#lib/server/version.ts';

export const init: ServerInit = () => {
	if (building) return;
	console.log(`[relay] code ${relayVersionText()}`);
	void pruneActivity().catch(() => {});
	setInterval(() => void pruneActivity().catch(() => {}), 24 * 60 * 60_000).unref();
	void sweep().catch(() => {});
	setInterval(() => void sweep().catch(() => {}), 5 * 60_000).unref();
};

const headers = securityHeaders({ production: !dev });

/** Security headers on every response; only the public landing may be indexed */
const handleSecurity: Handle = async ({ event, resolve }) => {
	if (isCrossSiteFormRequest(event.request, event.url)) {
		return new Response('Cross-site form submissions are not allowed', { status: 403 });
	}
	const response = await resolve(event);
	for (const [name, value] of Object.entries(headers)) {
		if (!response.headers.has(name)) response.headers.set(name, value);
	}
	if (!isIndexable(event.url.pathname) && !response.headers.has('X-Robots-Tag'))
		response.headers.set('X-Robots-Tag', 'noindex, nofollow');
	return response;
};

const handleAuth: Handle = async ({ event, resolve }) => {
	event.locals.user = null;
	event.locals.session = null;
	if (isBearerOnlyPath(event.url.pathname)) return resolve(event);
	const session = await auth.api.getSession({ headers: event.request.headers });
	if (session) {
		event.locals.user = session.user;
		event.locals.session = session.session;
	}
	return svelteKitHandler({ event, resolve, auth, building });
};

export const handle: Handle = sequence(handleSecurity, handleAuth);

export const handleError: HandleServerError = ({ kind, error, issues, event }) => {
	if (kind === 'validation') {
		const custom = issues?.find((issue) => 'code' in issue && issue.code === 'custom');
		return { code: 'INVALID_INPUT', message: custom?.message ?? 'Invalid input.' };
	}
	if (kind === 'app') return { ...error, code: isErrorCode(error.code) ? error.code : 'GENERIC' };
	if (kind === 'framework') {
		return { code: error.status === 404 ? 'NOT_FOUND' : 'GENERIC', message: error.message };
	}
	const id = crypto.randomUUID().slice(0, 8);
	console.error(`[error ${id}] ${event.request.method} ${event.url.pathname}`, error);
	const detail = dev && error instanceof Error ? error.message : null;
	return { code: 'GENERIC', message: detail ?? 'Internal error', id };
};
