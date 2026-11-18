/**
 * x.profile: an X profile (bio, counts, links) and its latest posts, read from X's own GraphQL
 * responses (UserByScreenName, then the timeline of the chosen tab). Read only: no follows.
 */
type Input = { handle: string; count?: number; tab?: 'posts' | 'replies' | 'media' };

export default async function run(page: Page, input: Input) {
	const raw = String(input.handle ?? '').trim();
	const handle = (raw.match(/(?:x|twitter)\.com\/(?:#!\/)?@?([A-Za-z0-9_]{1,15})/i)?.[1] ?? raw)
		.replace(/^@/, '')
		.split(/[/?#]/)[0]!;
	if (!/^[A-Za-z0-9_]{1,15}$/.test(handle)) {
		throw new Error(`"${raw}" is not an X handle: give @name, name or https://x.com/name.`);
	}
	const N = Math.max(1, Math.min(Math.floor(Number(input.count ?? 20)) || 20, 100));
	const tab = input.tab ?? 'posts';
	const ops =
		tab === 'replies'
			? ['UserTweetsAndReplies']
			: tab === 'media'
				? ['UserMedia']
				: ['UserTweets', 'UserOriginalsTimeline'];
	const isTimeline = (r: { url(): string }) => {
		const p = r.url().split('?')[0]!;
		return p.includes('/graphql/') && ops.some((op) => p.endsWith('/' + op));
	};

	const num = (v: any) => (v == null || v === '' ? null : Number(v));
	const iso = (s: any) => {
		const d = new Date(s);
		return isNaN(d.getTime()) ? (s ?? null) : d.toISOString();
	};
	const decode = (s: string) =>
		s.split('&lt;').join('<').split('&gt;').join('>').split('&amp;').join('&');
	const userOf = (u: any) => ({
		handle: u?.core?.screen_name ?? u?.legacy?.screen_name ?? null,
		name: u?.core?.name ?? u?.legacy?.name ?? null,
		verified: !!u?.is_blue_verified,
		avatar: u?.avatar?.image_url ?? u?.legacy?.profile_image_url_https ?? null
	});
	const unwrap = (t: any) => (t?.__typename === 'TweetWithVisibilityResults' ? t.tweet : t);
	const textOf = (t: any) => {
		const note = t?.note_tweet?.note_tweet_results?.result;
		let text: string = note?.text ?? t?.legacy?.full_text ?? '';
		for (const u of note?.entity_set?.urls ?? t?.legacy?.entities?.urls ?? [])
			if (u.url && u.expanded_url) text = text.split(u.url).join(u.expanded_url);
		for (const m of t?.legacy?.entities?.media ?? []) if (m.url) text = text.split(m.url).join('');
		return decode(text.trim());
	};
	const shape = (rawTweet: any): any => {
		const t = unwrap(rawTweet);
		if (!t || !t.legacy) return null;
		const a = userOf(t.core?.user_results?.result);
		const id = t.rest_id ?? t.legacy.id_str;
		const url = a.handle
			? `https://x.com/${a.handle}/status/${id}`
			: `https://x.com/i/status/${id}`;
		const media = (t.legacy.extended_entities?.media ?? []).map((m: any) => ({
			type: m.type,
			video: m.type === 'video' || m.type === 'animated_gif',
			preview: m.media_url_https ?? null,
			link: m.expanded_url ?? url
		}));
		return {
			id,
			url,
			author: a,
			text: textOf(t),
			createdAt: iso(t.legacy.created_at),
			metrics: {
				replies: num(t.legacy.reply_count),
				reposts: num(t.legacy.retweet_count),
				likes: num(t.legacy.favorite_count),
				views: num(t.views?.count)
			},
			media,
			inReplyTo: t.legacy.in_reply_to_screen_name ?? null,
			quoted: t.quoted_status_result?.result ? shape(t.quoted_status_result.result) : null
		};
	};

	// 1. The profile: UserByScreenName answers as the page loads
	await page.goto(
		`https://x.com/${handle}${tab === 'replies' ? '/with_replies' : tab === 'media' ? '/media' : ''}`
	);
	let userData: any = null;
	try {
		const r = await page.waitForResponse(
			(r) => r.url().split('?')[0]!.endsWith('/UserByScreenName'),
			{ timeout: 20000 }
		);
		userData = await r.json();
	} catch {
		throw new Error('No profile data from X: is the owner logged in to x.com?');
	}
	const u = userData?.data?.user?.result;
	if (!u || u.__typename === 'UserUnavailable') {
		throw new Error(`@${handle} does not exist or is unavailable (suspended or deactivated).`);
	}
	const me = userOf(u);
	const legacy = u.legacy ?? {};
	const tco = u.website?.url ?? legacy.url ?? null;
	const site =
		(u.profile_bio?.entities?.url?.urls ?? legacy.entities?.url?.urls ?? []).find(
			(x: any) => x.url === tco
		)?.expanded_url ?? tco;
	let bio: string = u.profile_bio?.description ?? legacy.description ?? '';
	for (const x of u.profile_bio?.entities?.description?.urls ??
		legacy.entities?.description?.urls ??
		[])
		if (x.url && x.expanded_url) bio = bio.split(x.url).join(x.expanded_url);
	const rel = u.relationship_perspectives ?? {};
	const isProtected = !!(u.privacy?.protected ?? legacy.protected);
	const profile = {
		id: u.rest_id ?? null,
		handle: me.handle ?? handle,
		name: me.name,
		url: `https://x.com/${me.handle ?? handle}`,
		avatar: me.avatar ? String(me.avatar).replace('_normal.', '_400x400.') : null,
		banner: u.banner?.image_url ?? legacy.profile_banner_url ?? null,
		bio: decode(bio),
		location: u.location?.location ?? legacy.location ?? null,
		website: site,
		joinedAt: iso(u.core?.created_at ?? legacy.created_at),
		verified: me.verified,
		verifiedType: u.verification?.verified_type ?? null,
		protected: isProtected,
		followers: num(u.relationship_counts?.followers ?? legacy.followers_count),
		following: num(u.relationship_counts?.following ?? legacy.friends_count),
		posts: num(u.tweet_counts?.tweets ?? legacy.statuses_count),
		youFollow: !!(rel.following ?? legacy.following),
		followsYou: !!(rel.followed_by ?? legacy.followed_by)
	};

	// 2. The tab's timeline, page by page
	const posts: any[] = [];
	const seen = new Set<string>();
	const add = (itemContent: any, pinned: boolean) => {
		if (!itemContent || itemContent.itemType !== 'TimelineTweet') return;
		if (itemContent.promotedMetadata) return;
		const rawTweet = unwrap(itemContent.tweet_results?.result);
		if (!rawTweet?.legacy) return;
		const rtRaw = rawTweet.legacy.retweeted_status_result?.result;
		const post = shape(rtRaw ?? rawTweet);
		if (!post || seen.has(post.id)) return;
		seen.add(post.id);
		post.repost = !!rtRaw;
		post.pinned = pinned;
		posts.push(post);
	};
	const ingest = (data: any) => {
		const result = data?.data?.user?.result;
		const tl = result?.timeline?.timeline ?? result?.timeline_v2?.timeline ?? result?.timeline;
		for (const ins of tl?.instructions ?? []) {
			if (ins.type === 'TimelinePinEntry') add(ins.entry?.content?.itemContent, true);
			for (const e of ins.entries ?? []) {
				const c = e.content ?? {};
				if (c.itemContent) add(c.itemContent, false);
				for (const it of c.items ?? []) add(it.item?.itemContent, false);
			}
			for (const it of ins.moduleItems ?? []) add(it.item?.itemContent, false);
		}
	};
	const nextPage = async (ms: number) => {
		try {
			ingest(await (await page.waitForResponse(isTimeline, { timeout: ms })).json());
			return true;
		} catch {
			return false;
		}
	};
	let pages = 0;
	if (!isProtected || profile.youFollow) {
		if (await nextPage(20000)) pages++;
		const cells = page.locator('[data-testid="cellInnerDiv"]');
		let idle = 0;
		while (pages > 0 && posts.length < N && idle < 40) {
			try {
				await cells.last().scrollIntoViewIfNeeded();
			} catch {}
			if (await nextPage(600)) {
				pages++;
				idle = 0;
			} else idle++;
		}
	}

	return {
		profile,
		tab,
		returned: Math.min(posts.length, N),
		note:
			isProtected && !profile.youFollow
				? 'Protected account: posts are visible to followers only.'
				: null,
		posts: posts.slice(0, N)
	};
}
