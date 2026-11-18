/**
 * instagram.profile: an Instagram profile (name, bio, counts) and its latest posts and reels.
 * Instagram's own GraphQL responses give the posts with captions and counts; the page header gives
 * the profile. Read only: no follows or likes.
 */
type Input = { username: string; count?: number };

export default async function run(page: Page, input: Input) {
	const BASE = 'https://www.instagram.com';
	const raw = String(input.username ?? '').trim();
	const username = (
		raw.match(/instagram\.com\/([A-Za-z0-9._]{1,30})/i)?.[1] ?? raw.replace(/^@/, '')
	).replace(/\/$/, '');
	if (
		!/^[A-Za-z0-9._]{1,30}$/.test(username) ||
		['p', 'reel', 'explore', 'accounts'].includes(username)
	)
		throw new Error(`"${raw}" is not an Instagram username: give @name, name or its link.`);
	const N = Math.max(1, Math.min(Math.floor(Number(input.count ?? 12)) || 12, 50));

	await page.goto(`${BASE}/${username}/`);
	if (/\/accounts\/login/.test(page.url()))
		throw new Error('Instagram asks to log in: the owner is not logged in to Instagram.');
	const header = page.locator('main header').first();
	try {
		await header.waitFor({ timeout: 20000 });
	} catch {
		const body = (await page.locator('body').innerText()).slice(0, 200);
		if (/isn't available|not available|page may have been removed/i.test(body))
			throw new Error(`@${username} does not exist or is unavailable.`);
		throw new Error('The Instagram profile did not load (a cookie or login screen?).');
	}
	const lines = (await header.innerText())
		.split('\n')
		.map((l) => l.trim())
		.filter(Boolean);
	const countOf = (word: string) => {
		const line = lines.find((l) => new RegExp(`\\b${word}\\b`, 'i').test(l));
		return line ? line.replace(new RegExp(`\\s*${word}.*$`, 'i'), '').trim() : null;
	};
	const statsAt = lines.findIndex((l) => /\bfollowing\b/i.test(l));
	const avatarImg = header.locator('img').first();
	const avatar = (await avatarImg.count()) ? await avatarImg.getAttribute('src') : null;
	const profile = {
		username,
		url: `${BASE}/${username}/`,
		name: statsAt >= 0 ? (lines[statsAt + 1] ?? null) : null,
		bio:
			statsAt >= 0
				? lines
						.slice(statsAt + 2)
						.filter((l) => !/^Followed by|^Follow$|^Message$|^Following$/i.test(l))
						.join('\n') || null
				: null,
		avatar,
		verified: (await header.getByTitle('Verified').count()) > 0,
		posts: countOf('posts?'),
		followers: countOf('followers?'),
		following: countOf('following'),
		private: (await page.getByText('This account is private').count()) > 0
	};

	const posts: any[] = [];
	const seen = new Set<string>();
	const best = (c: any[] | undefined) =>
		(c ?? []).slice().sort((a, b) => (b.width ?? 0) - (a.width ?? 0))[0]?.url ?? null;
	const ingest = (data: any) => {
		const conn = data?.data?.xdt_api__v1__feed__user_timeline_graphql_connection;
		for (const edge of conn?.edges ?? []) {
			const m = edge?.node;
			if (!m?.code) continue;
			const kind =
				m.media_type === 8
					? 'carousel'
					: m.product_type === 'clips'
						? 'reel'
						: m.media_type === 2
							? 'video'
							: 'image';
			const url = `${BASE}/${kind === 'reel' ? 'reel' : 'p'}/${m.code}/`;
			if (seen.has(m.code)) continue;
			seen.add(m.code);
			const parts = m.carousel_media?.length ? m.carousel_media : [m];
			posts.push({
				id: String(m.pk ?? m.id ?? m.code),
				url,
				kind,
				caption: m.caption?.text ?? '',
				createdAt: m.taken_at ? new Date(m.taken_at * 1000).toISOString() : null,
				pinned: Array.isArray(m.timeline_pinned_user_ids) && m.timeline_pinned_user_ids.length > 0,
				likes: m.like_count ?? null,
				comments: m.comment_count ?? null,
				views: m.play_count ?? m.view_count ?? null,
				media: parts
					.slice(0, 10)
					.map((p: any) => ({
						preview: best(p.image_versions2?.candidates),
						video: p.media_type === 2,
						link: url
					}))
			});
		}
		return Boolean(conn);
	};
	const nextPage = async (ms: number) => {
		try {
			return ingest(
				await (
					await page.waitForResponse((r) => /\/graphql\/query|\/api\/graphql/.test(r.url()), {
						timeout: ms
					})
				).json()
			);
		} catch {
			return false;
		}
	};
	if (!profile.private) {
		for (let i = 0; i < 8 && !posts.length; i++) await nextPage(1500);
		const tiles = page.locator('main a[href*="/p/"], main a[href*="/reel/"]');
		let idle = 0;
		while (posts.length < N && idle < 15) {
			try {
				await tiles.last().scrollIntoViewIfNeeded();
			} catch {}
			if (await nextPage(1000)) idle = 0;
			else idle++;
		}
		// The first posts may come with the page itself: read the grid when nothing was recorded
		if (!posts.length) {
			const count = Math.min(await tiles.count(), N);
			for (let i = 0; i < count; i++) {
				const tile = tiles.nth(i);
				const href = (await tile.getAttribute('href')) ?? '';
				const code = href.match(/\/(?:p|reel)\/([\w-]+)/)?.[1];
				if (!code || seen.has(code)) continue;
				seen.add(code);
				const img = tile.locator('img').first();
				const url = `${BASE}${href.replace(/^\/[^/]+(?=\/(?:p|reel)\/)/, '')}`;
				posts.push({
					id: code,
					url,
					kind: href.includes('/reel/') ? 'reel' : 'image',
					caption: (await img.count()) ? ((await img.getAttribute('alt')) ?? '') : '',
					createdAt: null,
					pinned: false,
					likes: null,
					comments: null,
					views: null,
					media: (await img.count())
						? [
								{
									preview: await img.getAttribute('src'),
									video: href.includes('/reel/'),
									link: url
								}
							]
						: []
				});
			}
		}
	}
	return { profile, returned: Math.min(posts.length, N), posts: posts.slice(0, N) };
}
