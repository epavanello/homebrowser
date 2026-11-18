/**
 * youtube.channel: a YouTube channel (name, handle, subscribers, video count, description) and its
 * latest uploads from the Videos, Shorts or Live tab, read from the channel page. Read only.
 */
type Input = { channel: string; tab?: 'videos' | 'shorts' | 'streams'; count?: number };

export default async function run(page: Page, input: Input) {
	const BASE = 'https://www.youtube.com';
	const N = Math.max(1, Math.min(Math.floor(Number(input.count ?? 20)) || 20, 100));
	const tab = input.tab ?? 'videos';
	const raw = String(input.channel ?? '').trim();
	let path: string | null = null;
	const fromUrl = raw.match(
		/youtube\.com\/((?:@[\w.-]+)|(?:channel\/UC[\w-]{22})|(?:c\/[\w.-]+)|(?:user\/[\w.-]+))/i
	)?.[1];
	if (fromUrl) path = fromUrl;
	else if (/^@?[\w.-]{3,30}$/.test(raw) && !/^UC[\w-]{22}$/.test(raw))
		path = '@' + raw.replace(/^@/, '');
	else if (/^UC[\w-]{22}$/.test(raw)) path = 'channel/' + raw;
	if (!path)
		throw new Error(
			`"${raw}" is not a YouTube channel: give @handle, a channel id (UC…) or its link.`
		);

	await page.goto(`${BASE}/${path}/${tab}`);
	const header = page.locator('#page-header yt-page-header-renderer, #page-header').first();
	try {
		await header.waitFor({ timeout: 20000 });
	} catch {
		const body = (await page.locator('body').innerText()).slice(0, 200);
		throw new Error(
			/isn't available|not available|404/i.test(body)
				? `Channel ${path} does not exist.`
				: 'The channel page did not load.'
		);
	}
	const headerText = (await header.innerText())
		.split('\n')
		.map((l) => l.trim())
		.filter(Boolean);
	const h1 = header.getByRole('heading', { level: 1 });
	const name = (await h1.count())
		? (await h1.first().innerText()).trim()
		: (headerText.find((l) => l !== 'LIVE') ?? null);
	const verified = (await h1.count())
		? /verified/i.test(
				(await h1.first().getAttribute('aria-label')) ?? (await h1.first().ariaSnapshot())
			)
		: false;
	const handle = headerText.find((l) => /^@[\w.-]+$/.test(l)) ?? null;
	const subscribers =
		headerText.find((l) => /subscribers?$/i.test(l))?.replace(/\s*subscribers?$/i, '') ?? null;
	const videosCount =
		headerText.find((l) => /videos?$/i.test(l))?.replace(/\s*videos?$/i, '') ?? null;
	const moreAt = headerText.findIndex((l) => /^\.\.\.more$|^…more$/.test(l));
	const videosAt = headerText.findIndex((l) => /videos?$/i.test(l));
	const description =
		moreAt > videosAt && videosAt >= 0 ? headerText.slice(videosAt + 1, moreAt).join('\n') : null;
	const avatarImg = page
		.locator('#page-header yt-avatar-shape img, #page-header img.ytCoreImageHost')
		.first();
	const avatar = (await avatarImg.count()) ? await avatarImg.getAttribute('src') : null;
	const channelUrl = handle ? `${BASE}/${handle}` : `${BASE}/${path}`;

	const items = page.locator(
		'ytd-browse[page-subtype="channels"] ytd-rich-grid-renderer #contents > ytd-rich-item-renderer, ytd-rich-grid-renderer #contents > ytd-rich-item-renderer'
	);
	const videos: any[] = [];
	const seen = new Set<string>();
	try {
		await items.first().waitFor({ timeout: 10000 });
	} catch {}
	let done = 0;
	let idle = 0;
	while (videos.length < N && idle < 6 && (await items.count()) > 0) {
		const total = await items.count();
		if (total <= done) {
			idle++;
			await items.last().scrollIntoViewIfNeeded();
			await page.waitForTimeout(1500);
			continue;
		}
		idle = 0;
		for (; done < total && videos.length < N; done++) {
			const item = items.nth(done);
			const links = item.locator('a[href*="/watch?v="], a[href*="/shorts/"]');
			if (!(await links.count())) continue;
			const titled = item.locator(
				'a.ytLockupMetadataViewModelTitle, a#video-title-link, a#video-title, a.shortsLockupViewModelHostEndpoint[title]'
			);
			const link = (await titled.count()) ? titled.first() : links.last();
			const href = (await link.getAttribute('href')) ?? '';
			const id = href.match(/[?&]v=([\w-]{6,})/)?.[1] ?? href.match(/\/shorts\/([\w-]{6,})/)?.[1];
			if (!id || seen.has(id)) continue;
			seen.add(id);
			const lines = (await item.innerText())
				.split('\n')
				.map((l) => l.trim())
				.filter(Boolean);
			const title = (
				(await link.getAttribute('title')) ||
				(await link.innerText()).trim() ||
				lines.find((l) => !/^\d{1,2}(:\d{2}){1,2}$/.test(l)) ||
				''
			).trim();
			const short = href.includes('/shorts/');
			videos.push({
				id,
				url: short ? `${BASE}/shorts/${id}` : `${BASE}/watch?v=${id}`,
				kind: short ? 'short' : lines.some((l) => /^LIVE$|watching/i.test(l)) ? 'live' : 'video',
				title,
				thumbnail: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
				duration: lines.find((l) => /^\d{1,2}(:\d{2}){1,2}$/.test(l)) ?? null,
				views:
					lines.find((l) => l !== title && /views?$|watching$|^\d[\d.,]*\s?[KMB]?$/i.test(l)) ??
					null,
				published: lines.find((l) => /\bago$|^Streamed|^Premier|^Scheduled/i.test(l)) ?? null
			});
		}
	}
	return {
		channel: {
			name,
			handle,
			url: channelUrl,
			avatar: avatar && avatar.startsWith('https://') ? avatar : null,
			verified,
			subscribers,
			videos: videosCount,
			description
		},
		tab,
		returned: videos.length,
		videos
	};
}
