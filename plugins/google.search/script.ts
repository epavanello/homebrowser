/**
 * google.search: the organic web results of a Google search, read from the results page.
 * Ads (outside the results list), shopping and video carousels, "People also ask" and the AI
 * overview are left out: only result blocks whose title is a heading inside a link are read.
 * Read only.
 */
type Input = { query: string; count?: number; lang?: string; country?: string };

export default async function run(page: Page, input: Input) {
	const query = String(input.query ?? '').trim();
	if (!query) throw new Error('query is empty: give the words to search for.');
	if (query.length > 500) throw new Error('query is longer than 500 characters.');
	const count = Math.max(1, Math.min(Math.floor(Number(input.count ?? 10)) || 10, 30));
	const code = (value: unknown, name: string) => {
		const text = String(value ?? '')
			.trim()
			.toLowerCase();
		if (text && !/^[a-z]{2,3}(-[a-z]{2,4})?$/.test(text)) {
			throw new Error(
				`${name} "${String(value)}" is not a language or country code (e.g. "it", "en", "us").`
			);
		}
		return text;
	};
	const lang = code(input.lang, 'lang');
	const country = code(input.country, 'country');

	// One organic result each: the current layout first, then structural fallbacks
	const BLOCKS = [
		'#rso [data-rpos]:has(a h3)',
		'#rso div.g:has(a h3)',
		'#rso [data-hveid]:has(a h3):not(:has([data-hveid] a h3))'
	];
	const SNIPPETS = ['.VwiC3b', '[data-sncf="1"]'];
	const RELATED = '#botstuff a[href^="/search"]:not([role=navigation] a):not(table a)';
	const NEXT = 'a#pnnext, [role=navigation] a[href*="start="]';
	const REJECT_LABELS = [
		'Reject all',
		'Rifiuta tutto',
		'Alle ablehnen',
		'Tout refuser',
		'Rechazar todo',
		'Rejeitar tudo',
		'Alles afwijzen'
	];
	// A date Google puts before a snippet: "3 days ago — …", "12 Mar 2024 — …"
	const DATED = /^(.{2,30}?)\s+[—–]\s+(.+)$/s;

	const searchUrl = (start: number) => {
		const params = new URLSearchParams({ q: query });
		if (lang) params.set('hl', lang);
		if (country) params.set('gl', country);
		if (start) params.set('start', String(start));
		return `https://www.google.com/search?${params}`;
	};

	/** A captcha stops the run; a plain consent page is answered "Reject all", never accepted */
	const passGate = async () => {
		if (page.url().includes('/sorry/') || (await page.locator('#captcha-form').count())) {
			throw new Error(
				'Google shows a captcha: open the live browser and solve it on google.com, then run this again.'
			);
		}
		const consent =
			page.url().includes('consent.google.') ||
			(await page.locator('form[action*="consent.google"]').count()) > 0;
		if (!consent) return;
		// "Reject all" is the form that sets set_eom=true; else the button by its label
		let reject: Locator | null = page.locator(
			'form:has(input[name="set_eom"][value="true"]) button'
		);
		if ((await reject.count()) !== 1) reject = null;
		for (const name of REJECT_LABELS) {
			if (reject) break;
			const button = page.getByRole('button', { name, exact: true });
			if ((await button.count()) === 1) reject = button;
		}
		if (!reject) {
			throw new Error(
				'Google shows a consent page: open the live browser and solve it there (this plugin only ever rejects cookies, and found no reject button), then run this again.'
			);
		}
		await reject.click();
		await page.waitForTimeout(1500);
		if (page.url().includes('consent.google.')) {
			throw new Error(
				'Google still shows its consent page: open the live browser and solve it there, then run this again.'
			);
		}
	};

	/** The result's link: direct when Google gives one, else Google's redirect link to it */
	const target = (href: string) => {
		const url = new URL(href, 'https://www.google.com');
		if (!/(^|\.)google\.[a-z.]+$/.test(url.hostname)) return { url: url.href, direct: true };
		if (url.pathname === '/url') {
			const real = url.searchParams.get('q') ?? url.searchParams.get('url') ?? '';
			if (/^https?:\/\//.test(real)) return { url: real, direct: true };
		}
		return { url: url.href, direct: false };
	};
	const hostOf = (url: string) => {
		try {
			return new URL(url).hostname.replace(/^www\./, '');
		} catch {
			return null;
		}
	};
	const clean = (text: string) => text.replace(/\s+/g, ' ').trim();

	type Result = {
		position: number;
		title: string;
		url: string;
		domain: string | null;
		site: string | null;
		displayUrl: string | null;
		favicon: string | null;
		snippet: string;
		date: string | null;
	};
	const results: Result[] = [];
	const seen = new Set<string>();
	let redirectLinks = false;
	let relatedSearches: string[] = [];

	/** Title → href of every result link, from one accessibility snapshot of the results */
	const hrefsByTitle = (snapshot: string) => {
		const found = new Map<string, string>();
		let last = '';
		for (const line of snapshot.split('\n')) {
			const url = /^\s*- \/url: "?([^"]+)"?$/.exec(line);
			if (url) last = url[1]!.trim();
			const heading = /heading "(.*)" \[level=3\]/.exec(line);
			if (heading && last) {
				const title = clean(heading[1]!.replace(/\\"/g, '"'));
				if (!found.has(title)) found.set(title, last);
				last = '';
			}
		}
		return found;
	};

	for (let pageNo = 0; results.length < count && pageNo < 3; pageNo++) {
		await page.goto(searchUrl(pageNo * 10));
		await passGate();
		await page
			.waitForSelector('#rso, #topstuff', {
				state: 'attached',
				timeout: 10_000
			})
			.catch(() => {});

		// Few calls per page (each one is a round trip to the browser): texts of all blocks,
		// links and snippets at once, and the links' hrefs from one snapshot
		let blockSelector = '';
		let blockTexts: string[] = [];
		for (const selector of BLOCKS) {
			blockTexts = await page.locator(selector).allInnerTexts();
			if (blockTexts.length) {
				blockSelector = selector;
				break;
			}
		}
		if (!blockTexts.length) {
			if (await page.locator('#search a h3, #rso h3').count()) {
				throw new Error(
					"Google's results page changed: there are titles but no result block matched. The plugin's locators need an update."
				);
			}
			if (pageNo === 0 && !(await page.locator('#search, #topstuff').count())) {
				throw new Error(
					`Google did not show a results page (${page.url()}): open the live browser to see why.`
				);
			}
			break; // no (more) results
		}
		const links = page.locator(`${blockSelector} a:has(h3)`);
		const linkTexts = await links.allInnerTexts();
		const snippets = (
			await page
				.locator(SNIPPETS.map((part) => `${blockSelector} ${part}`).join(', '))
				.allInnerTexts()
		)
			.map(clean)
			.filter(Boolean);
		const hrefs = hrefsByTitle(
			await page
				.locator('#rso')
				.ariaSnapshot()
				.catch(() => '')
		);

		let next = 0; // links and blocks are both in page order
		for (const raw of blockTexts) {
			if (results.length >= count) break;
			const blockText = clean(raw);
			// The block's link reads "Title / Site name / https://site › breadcrumb" (or "· metadata")
			let lines: string[] = [];
			let index = -1;
			for (let j = next; j < linkTexts.length; j++) {
				const candidate = linkTexts[j]!.split('\n').map(clean).filter(Boolean);
				if (candidate[0] && blockText.includes(candidate[0])) {
					lines = candidate;
					index = j;
					next = j + 1;
					break;
				}
			}
			const [title, ...rest] = lines;
			if (!title) continue;
			const cite = rest.find((line) => /^https?:\/\//.test(line)) ?? rest[1] ?? '';
			const site = rest.find((line) => line !== cite) ?? null;
			const key = `${title}|${cite}`;
			if (seen.has(key)) continue;
			seen.add(key);

			const href = hrefs.get(title) ?? (await links.nth(index).getAttribute('href')) ?? '';
			if (!href) continue;
			const { url, direct } = target(href);
			if (!direct) redirectLinks = true;
			const origin = /^(https?:\/\/[^\s›/]+)/.exec(cite)?.[1] ?? null;
			const domain = direct ? hostOf(url) : origin ? hostOf(origin) : null;

			let snippet = snippets.find((text) => blockText.includes(text)) ?? '';
			if (!snippet) {
				// Video and other rich results: the longest line under the link
				snippet = raw
					.split('\n')
					.map(clean)
					.filter((line) => !lines.includes(line))
					.reduce((best, line) => (line.length > best.length ? line : best), '');
				if (snippet.length < 40) snippet = '';
			}
			let date: string | null = null;
			const dated = DATED.exec(snippet);
			if (dated && /\d/.test(dated[1]!)) {
				date = dated[1]!;
				snippet = dated[2]!;
			} else if (cite && !origin && /\d/.test(cite)) {
				// Forums, videos and social posts: "120 comments · 3 weeks ago" instead of a URL
				date = cite.split(' · ').at(-1) ?? null;
			}

			results.push({
				position: results.length + 1,
				title,
				url,
				domain,
				site: site ?? domain,
				displayUrl: origin ? cite : null,
				favicon: domain ? `https://www.google.com/s2/favicons?domain=${domain}&sz=64` : null,
				snippet,
				date
			});
		}

		if (pageNo === 0) {
			const related = (await page.locator(RELATED).allInnerTexts()).map(clean);
			relatedSearches = [...new Set(related.filter((text) => text && !/^\d+$/.test(text)))].slice(
				0,
				8
			);
		}
		if (!(await page.locator(NEXT).count())) break;
	}

	return {
		query,
		...(redirectLinks ? { redirectLinks } : {}),
		results,
		...(relatedSearches.length ? { relatedSearches } : {})
	};
}
