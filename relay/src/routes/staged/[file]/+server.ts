import { error, json } from '@sveltejs/kit';
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { openStaged, putAnswer, receive, StageError } from '#lib/server/staged.ts';
import type { RequestHandler } from './$types';

/**
 * A staged file (see `staged.ts`), for the daemon's download: signed, short-lived links only.
 * Served as the type read from its bytes, never as a document.
 */
export const GET: RequestHandler = async ({ params, url }) => {
	const file = await openStaged(
		params.file,
		url.searchParams.get('e') ?? '',
		url.searchParams.get('s') ?? ''
	);
	if (!file) error(404, 'This file link is not valid or has expired.', { code: 'NOT_FOUND' });
	const body = Readable.toWeb(createReadStream(file.path)) as ReadableStream<Uint8Array>;
	return new Response(body, {
		headers: {
			'Content-Type': file.contentType,
			'Content-Length': String(file.bytes),
			'Content-Disposition': 'attachment',
			'Cache-Control': 'private, no-store',
			'X-Content-Type-Options': 'nosniff',
			'Cross-Origin-Resource-Policy': 'cross-origin',
			'Content-Security-Policy': "default-src 'none'; sandbox",
			'X-Robots-Tag': 'noindex, nofollow'
		}
	});
};

/**
 * The upload on a signed PUT link. In production `server.js` takes these requests before
 * SvelteKit (no body limit, streamed to disk); this handler serves `vite dev`.
 */
export const PUT: RequestHandler = async ({ params, url, request }) => {
	if (!request.body) return json({ error: 'The request has no body.' }, { status: 400 });
	try {
		const staged = await receive(
			params.file,
			url.searchParams.get('e') ?? '',
			url.searchParams.get('s') ?? '',
			Readable.fromWeb(request.body as import('node:stream/web').ReadableStream<Uint8Array>)
		);
		return json(putAnswer(staged), { headers: { 'Cache-Control': 'no-store' } });
	} catch (cause) {
		if (cause instanceof StageError) {
			return json({ error: cause.message }, { status: cause.status });
		}
		console.error('[staged] upload failed', cause instanceof Error ? cause.name : cause);
		return json({ error: 'The upload failed. Try again.' }, { status: 500 });
	}
};
