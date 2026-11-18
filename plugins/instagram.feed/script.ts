/**
 * instagram.feed: the owner's Instagram home feed, read from Instagram's own GraphQL responses
 * (the feed connection the web app loads). Read only: no likes, follows or comments.
 */
type Input = { count?: number; includeSuggested?: boolean };

export default async function run(page: Page, input: Input) {
	const N = Math.max(1, Math.min(Math.floor(Number(input.count ?? 12)) || 12, 50));
	const BASE = 'https://www.instagram.com';
	const posts: any[] = [];
	const seen = new Set<string>();
	let skippedAds = 0;

	const best = (candidates: any[] | undefined) =>
		(candidates ?? []).slice().sort((a, b) => (b.width ?? 0) - (a.width ?? 0))[0]?.url ?? null;
	const kindOf = (m: any) =>
		m.media_type === 8
			? 'carousel'
			: m.product_type === 'clips'
				? 'reel'
				: m.media_type === 2
					? 'video'
					: 'image';
	const shape = (m: any) => {
		const code = m.code ?? m.shortcode;
		const kind = kindOf(m);
		const parts = m.carousel_media?.length ? m.carousel_media : [m];
		const url = `${BASE}/${kind === 'reel' ? 'reel' : 'p'}/${code}/`;
		return {
			id: String(m.pk ?? m.id ?? code),
			url,
			kind,
			author: {
				username: m.user?.username ?? m.owner?.username ?? null,
				name: m.user?.full_name ?? null,
				avatar: m.user?.profile_pic_url ?? null,
				verified: !!m.user?.is_verified
			},
			caption: m.caption?.text ?? '',
			createdAt: m.taken_at ? new Date(m.taken_at * 1000).toISOString() : null,
			location: m.location?.name ?? null,
			likes: m.like_count ?? null,
			comments: m.comment_count ?? null,
			views: m.play_count ?? m.view_count ?? null,
			media: parts.slice(0, 10).map((p: any) => ({
				preview: best(p.image_versions2?.candidates),
				video: p.media_type === 2,
				link: url
			}))
		};
	};
	const ingest = (data: any) => {
		const conn = data?.data?.xdt_api__v1__feed__timeline__connection;
		for (const edge of conn?.edges ?? []) {
			const node = edge?.node ?? {};
			const m = node.media ?? node.explore_story?.media ?? null;
			if (!m) continue;
			if (node.ad || m.ad_id || m.is_ad || m.injected) {
				skippedAds++;
				continue;
			}
			if (!input.includeSuggested && (node.explore_story || m.is_suggested || node.suggested_users))
				continue;
			const post = shape(m);
			if (seen.has(post.id)) continue;
			seen.add(post.id);
			posts.push(post);
		}
		return Boolean(conn);
	};
	const isFeed = (r: { url(): string; request(): { method(): string } }) =>
		/\/graphql\/query|\/api\/graphql/.test(r.url());
	const nextPage = async (ms: number) => {
		const until = ms;
		try {
			const r = await page.waitForResponse(isFeed, { timeout: until });
			return ingest(await r.json());
		} catch {
			return false;
		}
	};

	// The first page is part of the HTML on a direct load: open another page, then go Home in
	// the app so the feed arrives as a GraphQL response
	await page.goto(`${BASE}/explore/`);
	if (
		/\/accounts\/login/.test(page.url()) ||
		(await page.locator('input[name="username"]').count())
	)
		throw new Error('Instagram asks to log in: the owner is not logged in to Instagram.');
	const home = page.locator('a[href="/"]').filter({ visible: true }).first();
	try {
		await home.waitFor({ timeout: 15000 });
	} catch {
		throw new Error('Instagram did not load (a cookie or login screen?).');
	}
	await home.click();
	let pages = 0;
	for (let i = 0; i < 12 && pages === 0; i++) if (await nextPage(2500)) pages++;
	const articles = page.locator('main article');
	let idle = 0;
	while (posts.length < N && idle < 25) {
		try {
			await articles.last().scrollIntoViewIfNeeded();
		} catch {}
		if (await nextPage(1000)) {
			pages++;
			idle = 0;
		} else idle++;
	}
	if (!posts.length)
		throw new Error('No feed data from Instagram (logged out, or the web app changed).');
	return { returned: Math.min(posts.length, N), skippedAds, posts: posts.slice(0, N) };
}
