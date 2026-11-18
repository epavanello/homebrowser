/**
 * x.home-timeline: the owner's X home timeline, read from X's own GraphQL responses.
 * Read only: no likes, posts or follows.
 */
type Input = { count?: number; feed?: 'for_you' | 'following'; includePromoted?: boolean };

export default async function run(page: Page, input: Input) {
	const N = Math.max(1, Math.min(Math.floor(Number(input.count ?? 20)) || 20, 100));
	const feed = input.feed === 'following' ? 'following' : 'for_you';
	const includePromoted = input.includePromoted === true;
	const opName = feed === 'following' ? 'HomeLatestTimeline' : 'HomeTimeline';
	const isTimeline = (r: { url(): string }) => {
		const p = r.url().split('?')[0]!;
		return p.includes('/graphql/') && p.endsWith('/' + opName);
	};

	const user = (t: any) => {
		const u = t?.core?.user_results?.result ?? {};
		return {
			handle: u.core?.screen_name ?? u.legacy?.screen_name ?? null,
			name: u.core?.name ?? u.legacy?.name ?? null,
			verified: !!u.is_blue_verified,
			avatar: u.avatar?.image_url ?? u.legacy?.profile_image_url_https ?? null
		};
	};
	const unwrap = (t: any) => (t?.__typename === 'TweetWithVisibilityResults' ? t.tweet : t);
	const num = (v: any) => (v == null ? null : Number(v));
	const iso = (s: any) => {
		const d = new Date(s);
		return isNaN(d.getTime()) ? (s ?? null) : d.toISOString();
	};
	const decode = (s: string) =>
		s.split('&lt;').join('<').split('&gt;').join('>').split('&amp;').join('&');
	const textOf = (t: any) => {
		const note = t?.note_tweet?.note_tweet_results?.result;
		let text: string = note?.text ?? t?.legacy?.full_text ?? '';
		for (const u of note?.entity_set?.urls ?? t?.legacy?.entities?.urls ?? [])
			if (u.url && u.expanded_url) text = text.split(u.url).join(u.expanded_url);
		for (const m of t?.legacy?.entities?.media ?? []) if (m.url) text = text.split(m.url).join('');
		return decode(text.trim());
	};
	const shape = (raw: any): any => {
		const t = unwrap(raw);
		if (!t || !t.legacy) return null;
		const a = user(t);
		const id = t.rest_id ?? t.legacy.id_str;
		const url = a.handle ? `https://x.com/${a.handle}/status/${id}` : `https://x.com/i/status/${id}`;
		const media = (t.legacy.extended_entities?.media ?? []).map((m: any) => ({
			type: m.type,
			video: m.type === 'video' || m.type === 'animated_gif',
			url:
				m.type === 'photo'
					? m.media_url_https
					: ((m.video_info?.variants ?? [])
							.filter((v: any) => v.content_type === 'video/mp4')
							.sort((x: any, y: any) => (y.bitrate ?? 0) - (x.bitrate ?? 0))[0]?.url ??
						m.media_url_https),
			preview: m.media_url_https ?? null,
			link: m.expanded_url ?? url
		}));
		return {
			id,
			url,
			author: a,
			text: textOf(t),
			createdAt: iso(t.legacy.created_at),
			lang: t.legacy.lang ?? null,
			metrics: {
				replies: num(t.legacy.reply_count),
				reposts: num(t.legacy.retweet_count),
				quotes: num(t.legacy.quote_count),
				likes: num(t.legacy.favorite_count),
				bookmarks: num(t.legacy.bookmark_count),
				views: num(t.views?.count)
			},
			media,
			inReplyTo: t.legacy.in_reply_to_screen_name ?? null,
			quoted: t.quoted_status_result?.result ? shape(t.quoted_status_result.result) : null
		};
	};

	const posts: any[] = [];
	const seen = new Set<string>();
	let skippedPromoted = 0;
	const handleItem = (ic: any, promoted: boolean) => {
		if (!ic || ic.itemType !== 'TimelineTweet') return;
		const isAd = promoted || !!ic.promotedMetadata;
		if (isAd && !includePromoted) {
			skippedPromoted++;
			return;
		}
		const raw = unwrap(ic.tweet_results?.result);
		if (!raw?.legacy) return;
		const rtRaw = raw.legacy.retweeted_status_result?.result;
		const post = shape(rtRaw ?? raw);
		if (!post || seen.has(post.id)) return;
		seen.add(post.id);
		post.repostedBy = rtRaw ? user(raw) : null;
		post.promoted = isAd;
		posts.push(post);
	};
	const ingest = (data: any) => {
		for (const ins of data?.data?.home?.home_timeline_urt?.instructions ?? [])
			for (const e of ins.entries ?? []) {
				const promoted = String(e.entryId).startsWith('promoted-');
				const c = e.content ?? {};
				if (c.itemContent) handleItem(c.itemContent, promoted);
				for (const it of c.items ?? []) handleItem(it.item?.itemContent, promoted);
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

	// 1. Open home and select the requested tab (X remembers the last one used).
	await page.goto('https://x.com/home');
	await page.waitForSelector('[role="tab"]');
	const tab = page.locator('[role="tab"]').nth(feed === 'following' ? 1 : 0);
	if ((await tab.getAttribute('aria-selected')) !== 'true') await tab.click();

	// 2. First page (retry once with a reload: the first load is sometimes slow).
	let pages = 0;
	if (await nextPage(20000)) pages++;
	else {
		await page.reload();
		if (await nextPage(25000)) pages++;
	}
	if (pages === 0) throw new Error('No ' + opName + ' response: is the owner logged in to x.com?');

	// 3. More pages: wheel/End do not reach X's virtual list; scrolling the last rendered post
	//    into view does (about 25 steps per page).
	const arts = page.locator('article');
	let idle = 0;
	while (posts.length < N && idle < 45) {
		try {
			await arts.last().scrollIntoViewIfNeeded();
		} catch {}
		if (await nextPage(600)) {
			pages++;
			idle = 0;
		} else idle++;
	}

	return {
		feed,
		requested: N,
		returned: Math.min(posts.length, N),
		pagesFetched: pages,
		skippedPromoted,
		posts: posts.slice(0, N)
	};
}
