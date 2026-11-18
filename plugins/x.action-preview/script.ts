/**
 * x.action-preview: shows what a reply, quote or new post would look like before it is sent:
 * the target post (media, a few replies) and the draft under it, with X's length rule. Reads
 * only: it never opens the composer, types or clicks anything.
 */
type Input = {
	kind: 'reply' | 'quote' | 'post';
	targetUrl?: string;
	text: string;
	longPosts?: boolean;
	schedule?: string;
};

export default async function run(page: Page, input: Input) {
	const kind = input.kind;
	if (!['reply', 'quote', 'post'].includes(kind))
		throw new Error('kind must be reply, quote or post.');
	const text = String(input.text ?? '');
	const raw = String(input.targetUrl ?? '').trim();
	const id = raw.match(/status(?:es)?\/(\d{5,25})/)?.[1] ?? (/^\d{5,25}$/.test(raw) ? raw : null);
	if (kind !== 'post' && !id)
		throw new Error(
			`kind "${kind}" needs targetUrl: the post's link (https://x.com/name/status/123…).`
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

	// X's length rule, as in x.post (twitter-text v3, simplified): URLs 23, wide chars and emoji 2
	const LIMIT = input.longPosts ? 25000 : 280;
	const URL_RE =
		/https?:\/\/[^\s]+|\b(?:[a-z0-9-]+\.)+(?:com|org|net|io|dev|co|ai|app|it|de|fr|uk|me|ly|gg|tv)\b(?:\/[^\s]*)?/gi;
	const narrow = (cp: number) =>
		(cp >= 0 && cp <= 4351) ||
		(cp >= 8192 && cp <= 8205) ||
		(cp >= 8208 && cp <= 8223) ||
		(cp >= 8242 && cp <= 8247);
	const weighted = (s: string) => {
		let length = 0;
		const rest = s.replace(URL_RE, () => {
			length += 23;
			return '';
		});
		const chars = Array.from(rest);
		for (let i = 0; i < chars.length; i++) {
			const cp = chars[i]!.codePointAt(0)!;
			if (/\p{Extended_Pictographic}/u.test(chars[i]!)) {
				length += 2;
				while (i + 1 < chars.length) {
					const next = chars[i + 1]!.codePointAt(0)!;
					if (next === 0xfe0f || (next >= 0x1f3fb && next <= 0x1f3ff)) i++;
					else if (next === 0x200d && i + 2 < chars.length) i += 2;
					else break;
				}
			} else length += narrow(cp) ? 1 : 2;
		}
		return length;
	};
	const length = weighted(text);
	const problems: string[] = [];
	if (!text.trim()) problems.push('The text is empty.');
	if (length > LIMIT)
		problems.push(
			`${length} characters as X counts them (URLs 23, emoji 2), the limit is ${LIMIT}${input.longPosts ? '' : ' (25,000 with longPosts for Premium accounts)'}.`
		);

	// schedule, as x.post takes it: shown on the draft, checked like x.post checks it
	let sendAt: string | null = null;
	if (input.schedule) {
		const m = String(input.schedule)
			.trim()
			.match(
				/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/
			);
		if (!m)
			problems.push(
				`schedule: "${input.schedule}" is not a date and time (2026-11-20T09:30, or with +01:00).`
			);
		else {
			const [y, mo, d, h, mi] = m.slice(1, 6).map(Number) as [
				number,
				number,
				number,
				number,
				number
			];
			const zone = m[6];
			const offset = !zone
				? null
				: zone === 'Z'
					? 0
					: (zone[0] === '-' ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(-2)));
			const two = (n: number) => String(n).padStart(2, '0');
			const at = Date.UTC(y, mo - 1, d, h, mi) - (offset ?? 0) * 60000;
			const slack = offset === null ? 14 * 3600e3 : 0;
			if (isNaN(at) || mo < 1 || mo > 12 || d < 1 || d > 31)
				problems.push(`schedule: "${input.schedule}" is not a valid date.`);
			else if (at + slack < Date.now() + 5 * 60000)
				problems.push('schedule: the time must be at least 5 minutes in the future.');
			else if (at - slack > Date.now() + 540 * 86400e3)
				problems.push('schedule: X schedules at most about 18 months ahead.');
			sendAt =
				offset === null
					? `${y}-${two(mo)}-${two(d)} ${two(h)}:${two(mi)} (the browser's time zone)`
					: `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
		}
	}

	let target: any = null;
	const replies: any[] = [];
	if (id) {
		await page.goto(`https://x.com/i/status/${id}`);
		let data: any = null;
		try {
			data = await (await page.waitForResponse(gql('TweetDetail'), { timeout: 20000 })).json();
		} catch {
			if (loggedOut()) throw new Error(NOT_LOGGED_IN);
			throw new Error('X sent no data for the target post: is the owner logged in to x.com?');
		}
		for (const { ic } of itemsOf(data)) {
			if (ic?.itemType !== 'TimelineTweet' || ic.promotedMetadata) continue;
			const t = unwrap(ic.tweet_results?.result);
			const p = shape(t);
			if (!p) continue;
			if (p.id === id) target = p;
			else if (target && t.legacy?.in_reply_to_status_id_str === id && replies.length < 3)
				replies.push(p);
		}
		if (!target)
			throw new Error(`Post ${id} was not found (deleted, or from a protected account).`);
		if (kind === 'reply') {
			const reply = page
				.locator(`article[data-testid="tweet"]:has(a[href$="/status/${id}"]) [data-testid="reply"]`)
				.first();
			if ((await reply.count()) && !(await reply.isEnabled()))
				problems.push(
					'The author limits who can reply to this post: the owner may not be allowed.'
				);
		}
	} else {
		await page.goto('https://x.com/home');
		if (loggedOut()) throw new Error(NOT_LOGGED_IN);
	}

	// The owner, for the draft's header
	const href = await page
		.locator('[data-testid="AppTabBar_Profile_Link"]')
		.first()
		.getAttribute('href')
		.catch(() => null);
	if (!href && loggedOut()) throw new Error(NOT_LOGGED_IN);
	const avatar = await page
		.locator('[data-testid="SideNav_AccountSwitcher_Button"] img')
		.first()
		.getAttribute('src')
		.catch(() => null);
	const handle = href ? href.replace('/', '') : null;

	return {
		kind,
		ok: problems.length === 0,
		problems,
		target: kind === 'reply' ? target : null,
		replies: kind === 'reply' ? replies : [],
		draft: {
			author: { handle, avatar },
			label:
				kind === 'reply'
					? `Reply to @${target.author.handle}`
					: kind === 'quote'
						? 'Quote'
						: 'New post',
			text,
			length,
			limit: LIMIT,
			sendAt,
			quoted: kind === 'quote' ? target : null
		}
	};
}
