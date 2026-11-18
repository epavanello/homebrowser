/**
 * x.delete: ACTS, irreversibly. Deletes one of the owner's own X posts (or replies) with X's own
 * menu, or cancels one of their scheduled posts. Refuses posts by other accounts. dryRun checks
 * the post and clicks nothing.
 */
type Input = { url?: string; scheduled?: string; dryRun?: boolean };

export default async function run(page: Page, input: Input) {
	const raw = String(input.url ?? '').trim();
	const sched = String(input.scheduled ?? '').trim();
	if (!raw === !sched)
		throw new Error(
			'Nothing was deleted. Give url (a published post) or scheduled (a scheduled post id), one of them.'
		);
	if (sched && !/^\d{5,25}$/.test(sched))
		throw new Error(
			`Nothing was deleted. scheduled: "${sched}" is not a scheduled post id (x.scheduled lists them).`
		);
	const id = sched
		? sched
		: (raw.match(/status(?:es)?\/(\d{5,25})/)?.[1] ?? (/^\d{5,25}$/.test(raw) ? raw : null));
	if (!id)
		throw new Error(
			`Nothing was deleted. "${raw}" is not an X post: give https://x.com/name/status/123… or its id.`
		);

	// --- shared X helpers (same post shape as x.home-timeline) ---
	const num = (v: any) => (v == null || v === '' ? null : Number(v));
	const iso = (s: any) => {
		const d = new Date(s);
		return isNaN(d.getTime()) ? null : d.toISOString();
	};
	const decode = (s: string) =>
		s.split('&lt;').join('<').split('&gt;').join('>').split('&amp;').join('&');
	const user = (u: any) => ({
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
	const shape = (raw: any, deep = true): any => {
		const t = unwrap(raw);
		if (!t || !t.legacy) return null;
		const a = user(t.core?.user_results?.result);
		const id = t.rest_id ?? t.legacy.id_str;
		const url = a.handle
			? `https://x.com/${a.handle}/status/${id}`
			: `https://x.com/i/status/${id}`;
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
			media: (t.legacy.extended_entities?.media ?? []).map((m: any) => ({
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
			})),
			inReplyTo: t.legacy.in_reply_to_screen_name ?? null,
			quoted:
				deep && t.quoted_status_result?.result ? shape(t.quoted_status_result.result, false) : null
		};
	};
	const loggedOut = () => {
		const u = page.url();
		return u.includes('/login') || u.includes('/i/flow') || u === 'https://x.com/';
	};
	const NOT_LOGGED_IN =
		'Not logged in to x.com: ask the owner to log in (browser_handoff), then retry.';
	const gql = (op: string) => (r: { url(): string }) =>
		r.url().split('?')[0]!.includes('/graphql/') &&
		r
			.url()
			.split('?')[0]!
			.endsWith('/' + op);
	const findIns = (o: any, depth = 0): any[] => {
		if (!o || typeof o !== 'object' || depth > 9) return [];
		if (Array.isArray(o.instructions)) return o.instructions;
		for (const k of Object.keys(o)) {
			const found = findIns(o[k], depth + 1);
			if (found.length) return found;
		}
		return [];
	};
	/** Every item of a timeline response, with whether its entry is an ad */
	const itemsOf = (data: any) => {
		const out: { ic: any; promoted: boolean; entryId: string }[] = [];
		for (const ins of findIns(data)) {
			for (const e of ins.entries ?? (ins.entry ? [ins.entry] : [])) {
				const promoted = String(e.entryId).startsWith('promoted-');
				const c = e.content ?? {};
				if (c.itemContent) out.push({ ic: c.itemContent, promoted, entryId: e.entryId });
				for (const it of c.items ?? [])
					out.push({ ic: it.item?.itemContent, promoted, entryId: it.entryId ?? e.entryId });
			}
			for (const it of ins.moduleItems ?? [])
				out.push({ ic: it.item?.itemContent, promoted: false, entryId: it.entryId });
		}
		return out.filter((x) => x.ic);
	};
	/** A timeline post: reposts carry the original post and repostedBy */
	const timelinePost = (ic: any, promoted: boolean): any => {
		if (ic?.itemType !== 'TimelineTweet') return null;
		const raw = unwrap(ic.tweet_results?.result);
		if (!raw?.legacy) return null;
		const rtRaw = raw.legacy.retweeted_status_result?.result;
		const post = shape(rtRaw ?? raw);
		if (!post) return null;
		post.repostedBy = rtRaw ? user(raw.core?.user_results?.result) : null;
		post.promoted = promoted || !!ic.promotedMetadata;
		return post;
	};
	/** A user row (followers, reposters...) */
	const person = (u: any) => {
		const b = user(u);
		let bio: string = u?.profile_bio?.description ?? u?.legacy?.description ?? '';
		for (const x of u?.profile_bio?.entities?.description?.urls ??
			u?.legacy?.entities?.description?.urls ??
			[])
			if (x.url && x.expanded_url) bio = bio.split(x.url).join(x.expanded_url);
		const rel = u?.relationship_perspectives ?? {};
		return {
			...b,
			url: b.handle ? `https://x.com/${b.handle}` : null,
			bio: decode(bio),
			followers: num(u?.relationship_counts?.followers ?? u?.legacy?.followers_count),
			following: num(u?.relationship_counts?.following ?? u?.legacy?.friends_count),
			youFollow: !!(rel.following ?? u?.legacy?.following),
			followsYou: !!(rel.followed_by ?? u?.legacy?.followed_by)
		};
	};
	/**
	 * Reads a GraphQL timeline page by page: the first response, then more by scrolling the last
	 * rendered cell into view (X's virtual list ignores the wheel), until enough() or X stops.
	 */
	const readTimeline = async (
		ops: string[],
		ingest: (data: any) => void,
		enough: () => boolean,
		maxIdle = 30
	) => {
		const match = (r: { url(): string }) => ops.some((op) => gql(op)(r));
		const next = async (ms: number) => {
			try {
				ingest(await (await page.waitForResponse(match, { timeout: ms })).json());
				return true;
			} catch {
				return false;
			}
		};
		let pages = 0;
		if (await next(20000)) pages++;
		else {
			if (loggedOut()) throw new Error(NOT_LOGGED_IN);
			await page.reload();
			if (await next(25000)) pages++;
			else if (loggedOut()) throw new Error(NOT_LOGGED_IN);
			else throw new Error(`X sent no ${ops[0]} data: is the owner logged in to x.com?`);
		}
		const cells = page.locator('[data-testid="cellInnerDiv"]');
		let idle = 0;
		while (!enough() && idle < maxIdle) {
			try {
				await cells.last().scrollIntoViewIfNeeded();
			} catch {}
			if (await next(700)) {
				pages++;
				idle = 0;
			} else idle++;
		}
		return pages;
	};
	// --- end of shared helpers ---

	if (sched) {
		const fetchList = async () => {
			const r = await page.waitForResponse(gql('FetchScheduledTweets'), { timeout: 20000 });
			return ((await r.json())?.data?.viewer?.scheduled_tweet_list ?? []) as any[];
		};
		await page.goto('https://x.com/compose/post/unsent/scheduled');
		if (loggedOut()) throw new Error('Nothing was deleted. ' + NOT_LOGGED_IN);
		const list = await fetchList().catch(() => {
			throw new Error(
				'Nothing was deleted. X sent no scheduled posts list: is the owner logged in?'
			);
		});
		const item = list.find((x) => String(x.rest_id) === sched);
		if (!item)
			throw new Error(
				`Nothing was deleted. No scheduled post ${sched} (already sent or cancelled?).`
			);
		const text = decode(String(item.tweet_create_request?.status ?? ''));
		const summary = {
			id: sched,
			url: null,
			text: text.slice(0, 280),
			createdAt: null,
			scheduledAt: new Date(Number(item.scheduling_info?.execute_at)).toISOString()
		};
		if (input.dryRun) return { deleted: false, dryRun: true, post: summary };
		if (
			list.filter((x) => decode(String(x.tweet_create_request?.status ?? '')) === text).length > 1
		)
			throw new Error(
				'Nothing was deleted. Two scheduled posts have the same text: cancel it on x.com.'
			);
		await page.getByRole('button', { name: 'Edit' }).first().click();
		const box = page.getByRole('checkbox', { name: text.split('\n')[0]!.trim().slice(0, 100) });
		await box.first().waitFor({ timeout: 10000 });
		if ((await box.count()) !== 1) {
			await page.keyboard.press('Escape');
			throw new Error("Nothing was deleted. Could not single out the scheduled post in X's list.");
		}
		await box.first().click();
		await page.getByRole('button', { name: 'Delete', exact: true }).first().click();
		await page.locator('[data-testid="confirmationSheetConfirm"]').first().click();
		await page.waitForTimeout(2000);
		await page.goto('https://x.com/compose/post/unsent/scheduled');
		const after = await fetchList().catch(() => null);
		if (!after || after.some((x) => String(x.rest_id) === sched))
			throw new Error(
				'X did not confirm the cancellation: check https://x.com/compose/post/unsent/scheduled.'
			);
		return { deleted: true, dryRun: false, post: summary };
	}

	await page.goto(`https://x.com/i/status/${id}`);
	let post: any = null;
	try {
		const data = await (await page.waitForResponse(gql('TweetDetail'), { timeout: 20000 })).json();
		for (const { ic } of itemsOf(data)) {
			const p = ic?.itemType === 'TimelineTweet' ? shape(ic.tweet_results?.result, false) : null;
			if (p?.id === id) post = p;
		}
	} catch {
		if (loggedOut()) throw new Error('Nothing was deleted. ' + NOT_LOGGED_IN);
	}
	if (!post) throw new Error(`Nothing was deleted. Post ${id} was not found (already deleted?).`);
	const href = await page
		.locator('[data-testid="AppTabBar_Profile_Link"]')
		.first()
		.getAttribute('href');
	const me = String(href ?? '').replace('/', '');
	if (!me || me.toLowerCase() !== String(post.author.handle).toLowerCase())
		throw new Error(
			`Nothing was deleted. The post is by @${post.author.handle}, not the owner (@${me}).`
		);
	const summary = {
		id,
		url: post.url,
		text: post.text.slice(0, 280),
		createdAt: post.createdAt,
		scheduledAt: null
	};
	if (input.dryRun) return { deleted: false, dryRun: true, post: summary };

	const article = page
		.locator(`article[data-testid="tweet"]:has(a[href$="/status/${id}"])`)
		.first();
	await article.locator('[data-testid="caret"]').first().click();
	const item = page.getByRole('menuitem').filter({ hasText: 'Delete' });
	if (!(await item.count())) {
		await page.keyboard.press('Escape');
		throw new Error('Nothing was deleted. X shows no Delete in the post menu.');
	}
	await item.first().click();
	await page.locator('[data-testid="confirmationSheetConfirm"]').first().click();
	const ok = await page
		.waitForResponse(gql('DeleteTweet'), { timeout: 15000 })
		.then((r) => r.ok())
		.catch(() => false);
	if (!ok) throw new Error('X did not confirm the deletion: check the profile before retrying.');
	return { deleted: true, dryRun: false, post: summary };
}
