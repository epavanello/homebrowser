/**
 * youtube.subscriptions: the latest videos of the channels the owner subscribes to, read from the
 * youtube.com/feed/subscriptions page (its JSON is larger than scripts may read). Read only.
 */
type Input = { count?: number; shorts?: boolean };

export default async function run(page: Page, input: Input) {
	const N = Math.max(1, Math.min(Math.floor(Number(input.count ?? 20)) || 20, 100));
	const BASE = 'https://www.youtube.com';
	await page.goto(`${BASE}/feed/subscriptions`);
	if (/accounts\.google\.com|ServiceLogin/.test(page.url()))
		throw new Error('YouTube asks to sign in: the owner is not logged in to YouTube.');
	const items = page.locator(
		'ytd-browse ytd-rich-grid-renderer #contents > ytd-rich-item-renderer'
	);
	try {
		await items.first().waitFor({ timeout: 20000 });
	} catch {
		const body = (await page.locator('body').innerText()).slice(0, 300);
		if (/sign in|accedi/i.test(body))
			throw new Error('YouTube asks to sign in: the owner is not logged in to YouTube.');
		throw new Error(
			'No videos on the subscriptions page (no subscriptions yet, or the page did not load).'
		);
	}

	type Video = {
		id: string;
		url: string;
		kind: 'video' | 'short' | 'live';
		title: string;
		channel: string | null;
		channelUrl: string | null;
		avatar: string | null;
		thumbnail: string;
		duration: string | null;
		views: string | null;
		published: string | null;
	};
	const videos: Video[] = [];
	const seen = new Set<string>();
	const read = async (item: Locator): Promise<Video | null> => {
		const titleLink = item.locator(
			'a.ytLockupMetadataViewModelTitle, a#video-title-link, a#video-title'
		);
		const link = (await titleLink.count())
			? titleLink.first()
			: item.locator('a[href*="/watch?v="], a[href*="/shorts/"]').last();
		if (!(await link.count())) return null;
		const href = (await link.getAttribute('href')) ?? '';
		const id = href.match(/[?&]v=([\w-]{6,})/)?.[1] ?? href.match(/\/shorts\/([\w-]{6,})/)?.[1];
		if (!id) return null;
		const title = ((await link.getAttribute('title')) ?? (await link.innerText())).trim();
		const channelLink = item.locator('a[href^="/@"], a[href^="/channel/"]');
		const channel = (await channelLink.count())
			? (await channelLink.first().innerText()).trim()
			: null;
		const channelHref = (await channelLink.count())
			? await channelLink.first().getAttribute('href')
			: null;
		const avatarImg = item.locator('img.ytSpecAvatarShapeImage, yt-avatar-shape img, #avatar img');
		const avatar = (await avatarImg.count()) ? await avatarImg.first().getAttribute('src') : null;
		const lines = (await item.innerText())
			.split('\n')
			.map((l) => l.trim())
			.filter((l) => l && l !== title && l !== channel && l !== '•');
		const live = lines.some((l) => /^LIVE$|watching/i.test(l));
		const duration = lines.find((l) => /^\d{1,2}(:\d{2}){1,2}$/.test(l)) ?? null;
		const published = lines.find((l) => /\bago$|^Streamed|^Premier|^Scheduled/i.test(l)) ?? null;
		const views = lines.find((l) => /views?$|watching$|^\d[\d.,]*\s?[KMB]?$/i.test(l)) ?? null;
		const short = href.includes('/shorts/');
		return {
			id,
			url: short ? `${BASE}/shorts/${id}` : `${BASE}/watch?v=${id}`,
			kind: short ? 'short' : live ? 'live' : 'video',
			title,
			channel,
			channelUrl: channelHref ? BASE + channelHref : null,
			avatar: avatar && avatar.startsWith('https://') ? avatar : null,
			thumbnail: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
			duration,
			views,
			published
		};
	};

	let read_ = 0;
	let idle = 0;
	while (videos.length < N && idle < 8) {
		const total = await items.count();
		if (total <= read_) {
			idle++;
			await items.last().scrollIntoViewIfNeeded();
			await page.waitForTimeout(1500);
			continue;
		}
		idle = 0;
		for (; read_ < total && videos.length < N; read_++) {
			const video = await read(items.nth(read_));
			if (!video || seen.has(video.id)) continue;
			if (video.kind === 'short' && !input.shorts) continue;
			seen.add(video.id);
			videos.push(video);
		}
	}
	return { returned: videos.length, videos };
}
