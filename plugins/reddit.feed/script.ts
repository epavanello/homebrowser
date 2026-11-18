/**
 * reddit.feed: posts of the owner's home feed or of a subreddit, from Reddit's JSON listings.
 * Read only.
 */
type Input = {
	count?: number;
	sort?: 'best' | 'hot' | 'new' | 'top' | 'rising';
	subreddit?: string;
	time?: 'hour' | 'day' | 'week' | 'month' | 'year' | 'all';
};

export default async function run(page: Page, input: Input) {
	const BASE = 'https://www.reddit.com';
	const sub = (input.subreddit ?? '')
		.trim()
		.replace(/^\/?r\//i, '')
		.replace(/\/+$/, '');
	const sort = input.sort ?? (sub ? 'hot' : 'best');
	const count = Math.max(1, Math.min(input.count ?? 15, 100));
	const TEXT_MAX = 600;

	const read = async (url: string) => {
		await page.goto(url);
		const body = await page.locator('body').innerText();
		try {
			return JSON.parse(body);
		} catch {
			throw new Error(
				'Reddit did not answer with JSON (logged out, blocked or a wrong subreddit?): ' +
					body.slice(0, 120)
			);
		}
	};
	const bare = (u: string) => u.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '');
	const md = (s: string) =>
		String(s ?? '')
			.replace(/&#x200B;/g, '')
			.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, (_m, label, url) =>
				bare(label) === bare(url) ? url : `${label} (${url})`
			)
			.replace(/\*\*(.+?)\*\*/g, '$1')
			.replace(/__(.+?)__/g, '$1')
			.replace(/~~(.+?)~~/g, '$1')
			.replace(/^#{1,6}\s+/gm, '')
			.replace(/^\s*[*-]\s+/gm, '• ')
			.replace(/^>\s?/gm, '│ ')
			.replace(/\\([\\`*_{}\[\]()#+\-.!~>|^])/g, '$1')
			.trim();
	const pick = (list: any[]) =>
		(list ?? []).find((r: any) => r.width >= 640 || r.x >= 640) ?? (list ?? []).at(-1);
	const iso = (s: number) => new Date(s * 1000).toISOString();

	const mediaOf = (d: any, url: string) => {
		if (d.is_gallery && d.media_metadata) {
			const order = (d.gallery_data?.items ?? []).map((i: any) => i.media_id);
			return order
				.map((id: string) => d.media_metadata[id])
				.filter((m: any) => m?.status === 'valid')
				.slice(0, 20)
				.map((m: any) => ({
					preview: pick(m.p)?.u ?? m.s?.u ?? null,
					video: m.e === 'AnimatedImage',
					link: url
				}))
				.filter((m: any) => m.preview);
		}
		const img = d.preview?.images?.[0];
		const preview = (pick(img?.resolutions) ?? img?.source)?.url;
		if (!preview) return [];
		const video = !!d.is_video || d.post_hint === 'rich:video' || d.post_hint === 'hosted:video';
		return [{ preview, video, link: d.is_video || d.is_self ? url : d.url }];
	};
	const kindOf = (d: any) =>
		d.crosspost_parent_list?.length
			? 'crosspost'
			: d.is_gallery
				? 'gallery'
				: d.is_video || d.post_hint === 'hosted:video' || d.post_hint === 'rich:video'
					? 'video'
					: d.poll_data
						? 'poll'
						: d.post_hint === 'image'
							? 'image'
							: d.is_self
								? 'text'
								: 'link';

	const shape = (d: any, nested = false): any => {
		const url = BASE + d.permalink;
		const kind = kindOf(d);
		const sr = d.sr_detail ?? {};
		const deleted = !d.author || d.author === '[deleted]';
		const prefixed = d.subreddit_name_prefixed ?? 'r/' + d.subreddit;
		let text = md(d.selftext);
		const textTruncated = text.length > TEXT_MAX;
		if (textTruncated) text = text.slice(0, TEXT_MAX).trimEnd() + '…';
		return {
			id: d.id,
			url,
			subreddit: prefixed,
			subredditUrl: `${BASE}/${prefixed}/`,
			subredditIcon: String(sr.community_icon || sr.icon_img || '') || null,
			author: deleted ? '[deleted]' : 'u/' + d.author,
			authorUrl: deleted ? null : `${BASE}/user/${d.author}/`,
			title: d.title,
			kind,
			tags: [
				d.link_flair_text,
				d.over_18 && 'NSFW',
				d.spoiler && 'Spoiler',
				d.stickied && 'Pinned',
				d.is_original_content && 'OC',
				d.locked && 'Locked'
			]
				.filter(Boolean)
				.map(String),
			text,
			textTruncated,
			link: kind === 'link' || (kind === 'video' && !d.is_video) ? d.url : null,
			domain: d.domain ?? null,
			media: mediaOf(d, url),
			score: d.score ?? null,
			upvotePercent: d.upvote_ratio == null ? null : Math.round(d.upvote_ratio * 100),
			comments: d.num_comments ?? 0,
			createdAt: iso(d.created_utc),
			crosspost:
				!nested && d.crosspost_parent_list?.[0] ? shape(d.crosspost_parent_list[0], true) : null
		};
	};

	const path = sub ? `/r/${sub}/${sort}.json` : `/${sort}.json`;
	const params = new URLSearchParams({ limit: String(count), raw_json: '1', sr_detail: '1' });
	if (sort === 'top') params.set('t', input.time ?? 'day');
	const listing = await read(BASE + path + '?' + params);
	const posts = (listing?.data?.children ?? [])
		.filter((c: any) => c.kind === 't3')
		.map((c: any) => shape(c.data))
		.slice(0, count);
	return {
		feed: sub ? 'r/' + sub : 'home',
		sort,
		...(sort === 'top' ? { time: input.time ?? 'day' } : {}),
		returned: posts.length,
		posts
	};
}
