/**
 * What the address bar opens for what was typed, like Chrome's omnibox: a URL when it looks
 * like one (a scheme, a host with a known shape, localhost, an IP), a Google search otherwise.
 */

/** Longest query kept: the relay accepts URLs of at most 2000 characters */
const MAX_QUERY = 1500;

const HOST = String.raw`(?:localhost|(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+(?:\p{L}{2,63}|xn--[a-z0-9-]+))`;
const IPV4 = String.raw`(?:\d{1,3}(?:\.\d{1,3}){3})`;
const IPV6 = String.raw`(?:\[[0-9a-f:.]+\])`;
/** A host (with an optional port, path, query or fragment) and nothing else */
const LOOKS_LIKE_URL = new RegExp(
	String.raw`^(?:${HOST}|${IPV4}|${IPV6})(?::\d{1,5})?(?:[/?#]\S*)?$`,
	'iu'
);
const LOCAL = new RegExp(String.raw`^(?:localhost|${IPV4}|${IPV6})(?:[:/?#]|$)`, 'i');

export function googleSearch(query: string): string {
	return `https://www.google.com/search?q=${encodeURIComponent(query.slice(0, MAX_QUERY))}`;
}

/** The URL to open for the address bar's text, or null when it is empty */
export function addressTarget(text: string): string | null {
	const value = text.trim();
	if (!value) return null;
	// "?words": always a search, as in Chrome
	if (value.startsWith('?'))
		return value.slice(1).trim() ? googleSearch(value.slice(1).trim()) : null;
	if (/^https?:\/\/\S+$/i.test(value)) return valid(value) ?? googleSearch(value);
	if (!/\s/.test(value) && LOOKS_LIKE_URL.test(value)) {
		// Machines on a local network rarely have certificates
		const scheme = LOCAL.test(value) ? 'http' : 'https';
		return valid(`${scheme}://${value}`) ?? googleSearch(value);
	}
	return googleSearch(value);
}

function valid(url: string): string | null {
	try {
		const parsed = new URL(url);
		if (!/^https?:$/.test(parsed.protocol) || !parsed.hostname) return null;
		return parsed.href.length <= 2000 ? parsed.href : null;
	} catch {
		return null;
	}
}
