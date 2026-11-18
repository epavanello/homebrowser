/**
 * tiktok.profile: a TikTok profile (name, bio, followers, likes) and its latest videos, read from
 * the profile page and TikTok's own post item_list responses. Read only.
 */
type Input = { username: string; count?: number };

export default async function run(page: Page, input: Input) {
	const BASE = 'https://www.tiktok.com';
	const raw = String(input.username ?? '').trim();
	const username = raw.match(/tiktok\.com\/@([\w.]{2,24})/i)?.[1] ?? raw.replace(/^@/, '');
	if (!/^[\w.]{2,24}$/.test(username))
		throw new Error(`"${raw}" is not a TikTok username: give @name, name or the profile link.`);
	const N = Math.max(1, Math.min(Math.floor(Number(input.count ?? 12)) || 12, 50));

	await page.goto(`${BASE}/@${username}`);
	if (/\/login/.test(page.url()))
		throw new Error('TikTok asks to log in: the owner is not logged in to TikTok.');
	const title = page.locator('[data-e2e="user-title"]').first();
	try {
		await title.waitFor({ timeout: 20000 });
	} catch {
		const body = (await page.locator('body').innerText()).slice(0, 200);
		if (/couldn't find this account|not found/i.test(body))
			throw new Error(`@${username} does not exist.`);
		throw new Error('The TikTok profile did not load (a captcha or login screen?).');
	}
	const text = async (e2e: string) => {
		const el = page.locator(`[data-e2e="${e2e}"]`).first();
		return (await el.count()) ? (await el.innerText()).trim() || null : null;
	};
	const avatarImg = page.locator('[data-e2e="user-avatar"] img').first();
	const profile = {
		username,
		url: `${BASE}/@${username}`,
		name: await text('user-subtitle'),
		bio: await text('user-bio'),
		avatar: (await avatarImg.count()) ? await avatarImg.getAttribute('src') : null,
		verified:
			(await page.locator('[data-e2e="user-title"] svg, [data-e2e="user-verified"]').count()) > 0,
		followers: await text('followers-count'),
		following: await text('following-count'),
		likes: await text('likes-count'),
		private: (await page.getByText('This account is private').count()) > 0
	};

	const videos: any[] = [];
	const seen = new Set<string>();
	const ingest = (data: any) => {
		for (const it of data?.itemList ?? []) {
			if (!it?.id || seen.has(String(it.id))) continue;
			seen.add(String(it.id));
			videos.push({
				id: String(it.id),
				url: `${BASE}/@${username}/video/${it.id}`,
				description: it.desc ?? '',
				createdAt: it.createTime ? new Date(Number(it.createTime) * 1000).toISOString() : null,
				pinned: !!it.isPinnedItem,
				kind: it.imagePost ? 'photos' : 'video',
				duration: it.video?.duration ?? null,
				cover: it.video?.cover ?? null,
				stats: {
					plays: Number(it.stats?.playCount ?? NaN) || null,
					likes: Number(it.stats?.diggCount ?? NaN) || null,
					comments: Number(it.stats?.commentCount ?? NaN) || null,
					shares: Number(it.stats?.shareCount ?? NaN) || null
				}
			});
		}
	};
	const nextPage = async (ms: number) => {
		try {
			ingest(
				await (await page.waitForResponse('**/api/post/item_list/**', { timeout: ms })).json()
			);
			return true;
		} catch {
			return false;
		}
	};
	if (!profile.private) {
		await nextPage(15000);
		const tiles = page.locator('[data-e2e="user-post-item"]');
		let idle = 0;
		while (videos.length < N && idle < 12) {
			try {
				await tiles.last().scrollIntoViewIfNeeded();
			} catch {}
			if (await nextPage(1500)) idle = 0;
			else idle++;
		}
		// Without the JSON (first page inside the HTML), read the grid: links and view counts
		if (!videos.length) {
			const count = Math.min(await tiles.count(), N);
			for (let i = 0; i < count; i++) {
				const tile = tiles.nth(i);
				const a = tile.locator('a[href*="/video/"], a[href*="/photo/"]').first();
				if (!(await a.count())) continue;
				const href = (await a.getAttribute('href')) ?? '';
				const id = href.match(/\/(?:video|photo)\/(\d+)/)?.[1];
				if (!id || seen.has(id)) continue;
				seen.add(id);
				const img = tile.locator('img').first();
				const views = tile.locator('[data-e2e="video-views"]').first();
				videos.push({
					id,
					url: href.startsWith('http') ? href : BASE + href,
					description: (await img.count()) ? ((await img.getAttribute('alt')) ?? '') : '',
					createdAt: null,
					pinned: (await tile.getByText('Pinned').count()) > 0,
					kind: href.includes('/photo/') ? 'photos' : 'video',
					duration: null,
					cover: (await img.count()) ? await img.getAttribute('src') : null,
					stats: { plays: null, likes: null, comments: null, shares: null },
					views: (await views.count()) ? await views.innerText() : null
				});
			}
		}
	}
	return { profile, returned: Math.min(videos.length, N), videos: videos.slice(0, N) };
}
