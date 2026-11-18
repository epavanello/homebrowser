/**
 * tiktok.feed: videos of the owner's TikTok "For You" or "Following" feed, read from TikTok's own
 * item_list responses. Read only: no likes, follows or comments.
 */
type Input = { feed?: 'foryou' | 'following'; count?: number };

export default async function run(page: Page, input: Input) {
	const BASE = 'https://www.tiktok.com';
	const feed = input.feed ?? 'foryou';
	const N = Math.max(1, Math.min(Math.floor(Number(input.count ?? 10)) || 10, 50));
	const videos: any[] = [];
	const seen = new Set<string>();
	let skippedAds = 0;
	const isList = (r: { url(): string }) =>
		/\/api\/(recommend|following|preload)\/item_list|\/api\/(foryou|homepage)\/item_list/.test(
			r.url()
		);
	const shape = (it: any) => {
		const user = it.author?.uniqueId ?? null;
		return {
			id: String(it.id),
			url: user ? `${BASE}/@${user}/video/${it.id}` : `${BASE}/video/${it.id}`,
			author: {
				username: user,
				name: it.author?.nickname ?? null,
				avatar: it.author?.avatarThumb ?? it.author?.avatarMedium ?? null,
				verified: !!it.author?.verified
			},
			description: it.desc ?? '',
			createdAt: it.createTime ? new Date(Number(it.createTime) * 1000).toISOString() : null,
			duration: it.video?.duration ?? null,
			cover: it.video?.cover ?? it.video?.originCover ?? null,
			kind: it.imagePost ? 'photos' : 'video',
			music: it.music?.title
				? `${it.music.title}${it.music.authorName ? ' · ' + it.music.authorName : ''}`
				: null,
			stats: {
				plays: Number(it.stats?.playCount ?? it.statsV2?.playCount ?? NaN) || null,
				likes: Number(it.stats?.diggCount ?? it.statsV2?.diggCount ?? NaN) || null,
				comments: Number(it.stats?.commentCount ?? it.statsV2?.commentCount ?? NaN) || null,
				shares: Number(it.stats?.shareCount ?? it.statsV2?.shareCount ?? NaN) || null
			}
		};
	};
	const ingest = (data: any) => {
		for (const it of data?.itemList ?? data?.items ?? []) {
			if (!it?.id) continue;
			if (it.isAd || it.adAuthorization || it.ad_info) {
				skippedAds++;
				continue;
			}
			if (seen.has(String(it.id))) continue;
			seen.add(String(it.id));
			videos.push(shape(it));
		}
	};
	const nextPage = async (ms: number) => {
		try {
			ingest(await (await page.waitForResponse(isList, { timeout: ms })).json());
			return true;
		} catch {
			return false;
		}
	};

	await page.goto(`${BASE}/${feed === 'following' ? 'following' : 'foryou'}`);
	if (/\/login/.test(page.url()))
		throw new Error('TikTok asks to log in: the owner is not logged in to TikTok.');
	let pages = 0;
	if (await nextPage(20000)) pages++;
	const items = page.locator(
		'[data-e2e="recommend-list-item-container"], article, [data-e2e="feed-video"]'
	);
	let idle = 0;
	while (videos.length < N && idle < 20) {
		try {
			await items.last().scrollIntoViewIfNeeded();
		} catch {
			await page.keyboard.press('ArrowDown');
		}
		if (await nextPage(1500)) {
			pages++;
			idle = 0;
		} else idle++;
	}
	if (!videos.length)
		throw new Error('No videos from TikTok (logged out, a captcha, or the web app changed).');
	return { feed, returned: Math.min(videos.length, N), skippedAds, videos: videos.slice(0, N) };
}
