/**
 * Images of plugin views, through the relay. The chat panel may load images from the relay only
 * (its CSP), so the relay signs each image URL a view shows and serves it from `/plugin-media`:
 * - only https URLs on the plugin's own hosts (a script cannot point the owner's chat at an
 *   arbitrary server, or smuggle data out in an image URL);
 * - signed and short-lived, so `/plugin-media` is not an open proxy;
 * - the owner's chat never contacts third parties directly.
 */
import { BETTER_AUTH_SECRET, ORIGIN } from '$app/env/private';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

const TTL_MS = 24 * 60 * 60_000;

const key = () =>
	createHash('sha256')
		.update(`plugin-media:${BETTER_AUTH_SECRET ?? ''}`)
		.digest();

const sign = (url: string, expires: number) =>
	createHmac('sha256', key()).update(`${expires}|${url}`).digest('base64url');

export function allowedImage(url: string, hosts: string[]): boolean {
	try {
		const parsed = new URL(url);
		if (parsed.protocol !== 'https:') return false;
		const host = parsed.hostname.toLowerCase();
		return hosts.some((entry) => {
			const domain = entry.toLowerCase().replace(/^\*\./, '');
			return host === domain || host.endsWith(`.${domain}`);
		});
	} catch {
		return false;
	}
}

/** Original URL → signed relay URL, for the images on the plugin's hosts (others are left out) */
export function signImages(urls: string[], hosts: string[]): Record<string, string> {
	const expires = Date.now() + TTL_MS;
	const map: Record<string, string> = {};
	for (const url of urls.slice(0, 500)) {
		if (!allowedImage(url, hosts)) continue;
		const query = new URLSearchParams({ u: url, e: String(expires), s: sign(url, expires) });
		map[url] = `${ORIGIN}/plugin-media?${query}`;
	}
	return map;
}

export function verifyImage(url: string, expires: string, signature: string): boolean {
	const when = Number(expires);
	if (!url || !Number.isFinite(when) || when < Date.now() || !BETTER_AUTH_SECRET) return false;
	const expected = Buffer.from(sign(url, when));
	const given = Buffer.from(signature);
	return expected.length === given.length && timingSafeEqual(expected, given);
}
