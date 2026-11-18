import { error } from '@sveltejs/kit';
import { verifyImage } from '#lib/server/plugins/media.ts';
import type { RequestHandler } from './$types';

const MAX_BYTES = 8 * 1024 * 1024;

/** An image of a plugin view, fetched for the chat panel (signed URLs only, see `media.ts`) */
export const GET: RequestHandler = async ({ url }) => {
	const target = url.searchParams.get('u') ?? '';
	if (!verifyImage(target, url.searchParams.get('e') ?? '', url.searchParams.get('s') ?? '')) {
		error(403, 'This image link is not valid.', { code: 'FORBIDDEN' });
	}
	const upstream = await fetch(target, {
		redirect: 'follow',
		signal: AbortSignal.timeout(10_000),
		headers: { accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif' }
	}).catch(() => null);
	const type = upstream?.headers.get('content-type') ?? '';
	// SVG is a document that can run script when opened directly: never served from here
	if (!upstream?.ok || !/^image\/(png|jpe?g|gif|webp|avif)/i.test(type)) {
		error(404, 'Image not available.', { code: 'NOT_FOUND' });
	}
	const length = Number(upstream.headers.get('content-length') ?? 0);
	if (length > MAX_BYTES) error(404, 'Image too large.', { code: 'NOT_FOUND' });
	const body = new Uint8Array(await upstream.arrayBuffer());
	if (body.byteLength > MAX_BYTES) error(404, 'Image too large.', { code: 'NOT_FOUND' });
	return new Response(body, {
		headers: {
			'Content-Type': type,
			'Cache-Control': 'private, max-age=86400',
			'Cross-Origin-Resource-Policy': 'cross-origin',
			'Content-Security-Policy': "default-src 'none'; sandbox",
			'X-Robots-Tag': 'noindex, nofollow'
		}
	});
};
