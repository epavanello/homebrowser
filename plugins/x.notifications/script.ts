/**
 * x.notifications: the owner's X notifications (All, Priority and Mentions tabs, merged) since a time,
 * read from X's own NotificationsTimeline GraphQL responses. Opening the page marks them read
 * on X, as it does in the app.
 */
type Input = { since?: string; max?: number };

export default async function run(page: Page, input: Input) {
	const MAX = Math.max(1, Math.min(Math.floor(Number(input.max ?? 100)) || 100, 300));
	const sinceRaw = String(input.since ?? '24h')
		.trim()
		.toLowerCase();
	const now = new Date();
	let since: Date;
	const rel = sinceRaw.match(/^(\d{1,4})\s*([hd])$/);
	if (sinceRaw === 'today') since = new Date(now.getFullYear(), now.getMonth(), now.getDate());
	else if (sinceRaw === 'yesterday')
		since = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
	else if (rel)
		since = new Date(now.getTime() - Number(rel[1]) * (rel[2] === 'h' ? 3600e3 : 86400e3));
	else since = new Date(String(input.since));
	if (isNaN(since.getTime())) {
		throw new Error(
			`since "${input.since}" is not understood: use today, yesterday, 12h, 3d or an ISO date (2026-11-18T08:00:00Z).`
		);
	}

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
	// --- X 2026 web app (shared): no data-testid and binary timeline APIs, so it is read from the
	// accessibility tree (ariaSnapshot of main) plus image sources. The classic app keeps the
	// GraphQL path above. ---
	/** Waits for the app's nav: true on the 2026 app, false on the classic one or when logged out */
	const isModern = async () => {
		try {
			await page.waitForSelector('a[href="/home"]', { timeout: 15000 });
		} catch {
			return false;
		}
		return (await page.locator('[data-testid="AppTabBar_Home_Link"]').count()) === 0;
	};
	type SNode = { role: string; name: string; value: string; url: string | null; kids: SNode[] };
	const unquote = (v: string): string => {
		v = v.trim();
		if (v.startsWith('"') && v.endsWith('"') && v.length > 1) {
			try {
				return JSON.parse(v);
			} catch {
				return v.slice(1, -1);
			}
		}
		if (v.startsWith("'") && v.endsWith("'") && v.length > 1)
			return v.slice(1, -1).split("''").join("'");
		return v;
	};
	/** Parses Playwright's YAML aria snapshot into a tree of { role, name, value, url, kids } */
	const snapTree = (yaml: string): SNode[] => {
		const root: SNode = { role: 'root', name: '', value: '', url: null, kids: [] };
		const stack: { indent: number; node: SNode }[] = [{ indent: -1, node: root }];
		for (const line of yaml.split('\n')) {
			const m = line.match(/^(\s*)- (.*)$/);
			if (!m) continue;
			const indent = m[1]!.length;
			let body = m[2]!;
			while (stack.length > 1 && stack[stack.length - 1]!.indent >= indent) stack.pop();
			const parent = stack[stack.length - 1]!.node;
			if (body.startsWith('/url: ')) {
				parent.url = unquote(body.slice(6));
				continue;
			}
			let key = body;
			let rest = '';
			if (body.startsWith("'")) {
				let i = 1;
				key = '';
				while (i < body.length) {
					if (body[i] === "'") {
						if (body[i + 1] === "'") {
							key += "'";
							i += 2;
							continue;
						}
						break;
					}
					key += body[i];
					i++;
				}
				rest = body.slice(i + 1);
			} else {
				let quoted = false;
				let i = 0;
				for (; i < body.length; i++) {
					const c = body[i];
					if (c === '\\') i++;
					else if (c === '"') quoted = !quoted;
					else if (c === ':' && !quoted) break;
				}
				key = body.slice(0, i);
				rest = body.slice(i);
			}
			const role = key.match(/^[a-z]+/)?.[0] ?? '';
			let name = '';
			const nm = key.slice(role.length).match(/^ ("(?:[^"\\]|\\.)*")/);
			if (nm) name = unquote(nm[1]!);
			const node: SNode = {
				role,
				name,
				value: rest.startsWith(': ') ? unquote(rest.slice(2)) : '',
				url: null,
				kids: []
			};
			parent.kids.push(node);
			stack.push({ indent, node });
		}
		return root.kids;
	};
	/** The outermost nodes of a role (a quoted post's article stays inside its post) */
	const findAll = (nodes: SNode[], role: string, out: SNode[] = []): SNode[] => {
		for (const n of nodes) {
			if (n.role === role) out.push(n);
			else findAll(n.kids, role, out);
		}
		return out;
	};
	const flat = (n: SNode): string =>
		[n.role === 'text' ? n.value : n.kids.length ? '' : n.name || n.value, ...n.kids.map(flat)]
			.filter(Boolean)
			.join(' ');
	/** "2.7M" -> 2700000, "1,393" -> 1393 */
	const abbrev = (s: string | null | undefined) => {
		const m = String(s ?? '').match(/([\d.,]+)([KMB])?(?![a-z])/i);
		if (!m) return null;
		const n = Number(m[1]!.split(',').join(''));
		const k = { K: 1e3, M: 1e6, B: 1e9 }[String(m[2] ?? '').toUpperCase() as 'K'] ?? 1;
		return isNaN(n) ? null : Math.round(n * k);
	};
	/** A post id's creation time (X ids are snowflakes) */
	const idTime = (id: string) => {
		if (!(Number(id) > 1e15)) return null; // ids from before November 2010 hold no time
		return new Date(Math.floor(Number(id) / 4194304) + 1288834974657).toISOString();
	};
	const STATUS = /^\/([A-Za-z0-9_]{1,15})\/status\/(\d{5,25})/;
	/** A post from its article node (avatars and media files come from enrich) */
	const domPost = (art: SNode, nested = false): any => {
		const kids = art.kids;
		const handleOf = (n: SNode) =>
			n.url && /^\/[A-Za-z0-9_]{1,15}$/.test(n.url) ? n.url.slice(1) : null;
		const ai = kids.findIndex(
			(k) =>
				k.role === 'link' &&
				handleOf(k) &&
				k.kids.some((c) => c.role === 'img' && c.name.startsWith('@'))
		);
		if (ai < 0) return null;
		const handle = handleOf(kids[ai]!)!;
		let pinned = false;
		let repostedBy: any = null;
		for (const k of kids.slice(0, ai)) {
			const t = flat(k);
			if (/^pinned$/i.test(t.trim())) pinned = true;
			if (/reposted/i.test(t))
				repostedBy = {
					handle: handleOf(k),
					name: t.replace(/\s*reposted.*$/i, '').trim() || null,
					verified: false,
					avatar: null
				};
		}
		const same = (k: SNode) => handleOf(k)?.toLowerCase() === handle.toLowerCase();
		const nameNode = kids.find(
			(k, i) => i > ai && k.role === 'link' && same(k) && !k.name.startsWith('@')
		);
		let hi = kids.findIndex(
			(k, i) => i > ai && k.role === 'link' && same(k) && k.name.startsWith('@')
		);
		if (hi < 0) hi = ai;
		// The post's id: its analytics link, else its own timestamp link
		let id: string | null = null;
		let path: string | null = null;
		const links: SNode[] = [];
		const walk = (n: SNode) => {
			if (n.role === 'article') return;
			if (n.url) links.push(n);
			n.kids.forEach(walk);
		};
		kids.forEach(walk);
		const own = links.filter(
			(l) => STATUS.exec(l.url!)?.[1]!.toLowerCase() === handle.toLowerCase()
		);
		const pick =
			own.find((l) => /\/analytics$/.test(l.url!)) ??
			own.find((l) => /^\/[^/]+\/status\/\d+$/.test(l.url!)) ??
			links.find((l) => /^\/[^/]+\/status\/\d+$/.test(l.url!));
		if (pick) {
			const m = STATUS.exec(pick.url!)!;
			id = m[2]!;
			path = `/${m[1]}/status/${id}`;
		}
		if (!id) return null;
		const promoted = kids.some((k) => k.role === 'link' && k.name === 'Ad');
		const verified = kids
			.slice(ai, hi + 1)
			.some((k) => k.role === 'button' && k.name === 'Verified account');
		let i = hi + 1;
		while (
			i < kids.length &&
			(kids[i]!.role === 'button' ||
				(kids[i]!.role === 'text' && kids[i]!.value.trim() === '·') ||
				(kids[i]!.role === 'link' && (kids[i]!.name === 'Ad' || STATUS.test(kids[i]!.url ?? ''))))
		)
			i++;
		const parts: string[] = [];
		const media: any[] = [];
		let quoted: any = null;
		let inReplyTo: string | null = null;
		let replying = false;
		let card = false;
		let metrics: any = null;
		const url = `https://x.com${path}`;
		for (; i < kids.length; i++) {
			const k = kids[i]!;
			if (k.role === 'group') {
				const g = [k.name, ...k.kids.map((c) => c.name)].join(', ').toLowerCase();
				const count = (w: string) => {
					const m = g.match(new RegExp('([\\d,]+) ' + w));
					return m ? Number(m[1]!.split(',').join('')) : 0;
				};
				metrics = {
					replies: count('repl'),
					reposts: count('repost'),
					quotes: null,
					likes: count('like'),
					bookmarks: count('bookmark'),
					views: g.includes(' view') ? count('view') : null
				};
				break;
			}
			const inner = findAll(k.kids, 'article')[0];
			if (k.role === 'article' || inner) {
				quoted = domPost(k.role === 'article' ? k : inner!, true);
				continue;
			}
			if (k.role === 'link' && /\/(photo|video)\/\d+$/.test(k.url ?? '')) {
				const video = /\/video\//.test(k.url!);
				media.push({
					type: video ? 'video' : 'photo',
					video,
					url: null,
					preview: null,
					link: `https://x.com${k.url}`
				});
				continue;
			}
			if (k.role === 'img' && /video|gif/i.test(k.name)) {
				const gif = /gif/i.test(k.name);
				media.push({
					type: gif ? 'animated_gif' : 'video',
					video: true,
					url: null,
					preview: null,
					link: url
				});
				continue;
			}
			// A card (link preview) or another attachment: a link with content of its own
			if (/^Card image/.test(k.name) || (k.role === 'link' && k.kids.length)) {
				card = true;
				continue;
			}
			if (media.length || card || k.role === 'button' || k.role === 'img') continue;
			if (k.role === 'text') {
				const v = k.value.trim();
				if (v === 'Replying to') {
					replying = true;
					continue;
				}
				if (replying && /^(and|,|and \d+ others?)$/.test(v)) continue;
				replying = false;
				parts.push(v);
			} else if (k.role === 'link') {
				if (STATUS.test(k.url ?? '') || /^From /.test(k.name)) continue;
				if (replying && k.name.startsWith('@')) {
					inReplyTo ??= k.name.slice(1);
					continue;
				}
				replying = false;
				parts.push(k.name);
			}
		}
		return {
			id,
			url,
			author: { handle, name: nameNode?.name ?? null, verified, avatar: null },
			text: parts
				.join(' ')
				.replace(/ ([,.;:!?)’'])/g, '$1')
				.replace(/([(‘]) /g, '$1')
				// a quoted post's text starts with its video's length or "+3" more photos
				.replace(nested ? /^(?:(?:\d{1,2}:)?\d{1,2}:\d{2}|\+\d+)\s+/ : /^$/, '')
				.trim(),
			createdAt: idTime(id),
			lang: null,
			metrics: metrics ?? {
				replies: null,
				reposts: null,
				quotes: null,
				likes: null,
				bookmarks: null,
				views: null
			},
			media,
			inReplyTo,
			quoted,
			repostedBy,
			promoted,
			pinned,
			_path: path,
			_card: card
		};
	};
	/** Avatars and media files: the image sources of the post's article */
	const enrich = async (p: any) => {
		const path = p._path;
		delete p._path;
		delete p._card;
		if (p.quoted) {
			delete p.quoted._path;
			delete p.quoted._card;
			delete p.quoted.repostedBy;
			delete p.quoted.promoted;
			delete p.quoted.pinned;
		}
		try {
			// The last article holding a link to the post: the post itself, not one quoting it
			const imgs = await page
				.locator(`main article:has(a[href^="${path}"])`)
				.last()
				.locator('img[src*="pbs.twimg.com"]')
				.all();
			const list: { alt: string; src: string }[] = [];
			for (const img of imgs.slice(0, 12))
				list.push({
					alt: (await img.getAttribute('alt')) ?? '',
					src: (await img.getAttribute('src')) ?? ''
				});
			const at = (h: string | null, last = false) => {
				const xs = list.filter((x) => h && x.alt.toLowerCase() === '@' + h.toLowerCase());
				return (last ? xs[xs.length - 1] : xs[0])?.src ?? null;
			};
			p.author.avatar = at(p.author.handle);
			if (p.quoted) p.quoted.author.avatar = at(p.quoted.author.handle, true);
			const files = list
				.filter((x) => x.alt !== 'Card image' && /\/(media|card_img)\/|video_thumb/.test(x.src))
				.filter((x) => !/\/card_img\//.test(x.src))
				.map((x) => x.src);
			const fill = (post: any) => {
				for (const m of post.media) {
					const src = files.shift();
					if (!src) break;
					m.preview = src;
					m.url = m.video ? null : src.replace(/name=\w+/, 'name=large');
				}
			};
			fill(p);
			if (p.quoted) {
				fill(p.quoted);
				for (const src of files)
					p.quoted.media.push({
						type: /video_thumb/.test(src) ? 'video' : 'photo',
						video: /video_thumb/.test(src),
						url: /video_thumb/.test(src) ? null : src.replace(/name=\w+/, 'name=large'),
						preview: src,
						link: p.quoted.url
					});
			}
		} catch {}
		return p;
	};
	/** The posts rendered in main now, in page order */
	const domPosts = async () =>
		findAll(snapTree(await page.locator('main').first().ariaSnapshot()), 'article')
			.map((a) => domPost(a))
			.filter(Boolean);
	/** One step down the page: the last item of main into view, then the wheel */
	const scrollMore = async () => {
		try {
			await page.locator('main li').last().scrollIntoViewIfNeeded();
		} catch {}
		try {
			await page.mouse.wheel(0, 1500);
		} catch {}
		await page.waitForTimeout(900);
	};
	/**
	 * Reads the posts of the 2026 app's page as it scrolls: take() gets each new post once (with
	 * avatars and media) until enough() or nothing new comes for maxIdle steps. Returns the steps.
	 */
	const readDom = async (
		take: (p: any) => void,
		enough: () => boolean,
		maxIdle = 5,
		firstWait = 20000
	) => {
		try {
			await page.waitForSelector('main article', { timeout: firstWait });
		} catch {
			return 0;
		}
		await page.waitForTimeout(800);
		const seen = new Set<string>();
		let idle = 0;
		let steps = 0;
		while (!enough() && idle < maxIdle) {
			steps++;
			let fresh = 0;
			for (const p of await domPosts()) {
				if (seen.has(p.id)) continue;
				seen.add(p.id);
				fresh++;
				take(await enrich(p));
				if (enough()) break;
			}
			idle = fresh ? 0 : idle + 1;
			if (!enough() && idle < maxIdle) await scrollMore();
		}
		return steps;
	};
	// --- end of shared helpers ---

	const kindOf = (element: string, icon: string) => {
		const e = `${element} ${icon}`.toLowerCase();
		if (e.includes('repl')) return 'reply';
		if (e.includes('quote')) return 'quote';
		if (e.includes('mention')) return 'mention';
		if (e.includes('follow') || e.includes('person_icon')) return 'follow';
		if (e.includes('like') || e.includes('heart') || e.includes('favorite')) return 'like';
		if (e.includes('retweet') || e.includes('repost')) return 'repost';
		return 'other';
	};

	const items: any[] = [];
	const seen = new Set<string>();
	let unreadAbove = Infinity;
	let oldest = Infinity;
	let pages = 0;
	const ingest = (data: any) => {
		const tl = data?.data?.viewer_v2?.user_results?.result?.notification_timeline?.timeline;
		if (!tl) return false;
		pages++;
		for (const ins of tl.instructions ?? []) {
			if (
				ins.type === 'TimelineMarkEntriesUnreadGreaterThanSortIndex' &&
				unreadAbove === Infinity
			) {
				const v = Number(ins.sort_index ?? ins.sortIndex);
				if (!isNaN(v)) unreadAbove = v;
			}
			for (const e of ins.entries ?? []) {
				const c = e.content?.itemContent;
				if (!c) continue;
				const element = e.content?.clientEventInfo?.element ?? '';
				let item: any = null;
				if (c.itemType === 'TimelineNotification') {
					const users = (c.template?.from_users ?? [])
						.map((x: any) => user(x.user_results?.result))
						.filter((x: any) => x.handle);
					const target = (c.template?.target_objects ?? [])
						.map((x: any) => shape(x.tweet_results?.result, false))
						.find(Boolean);
					item = {
						id: c.id ?? e.entryId,
						type: kindOf(element, c.notification_icon ?? ''),
						text: decode(c.rich_message?.text ?? c.message?.text ?? ''),
						createdAt: iso(c.timestamp_ms),
						users: users.slice(0, 5),
						post: target ?? null,
						url:
							target?.url ??
							String(c.notification_url?.url ?? '').replace(
								'https://twitter.com/',
								'https://x.com/'
							) ??
							null
					};
				} else if (c.itemType === 'TimelineTweet') {
					const post = shape(c.tweet_results?.result);
					if (!post) continue;
					const kind = kindOf(element, '');
					const type = kind === 'other' ? 'mention' : kind;
					const who = post.author.name ?? '@' + post.author.handle;
					item = {
						id: post.id,
						type,
						text:
							type === 'reply'
								? `${who} replied to you`
								: type === 'quote'
									? `${who} quoted your post`
									: `${who} mentioned you`,
						createdAt: post.createdAt,
						users: [post.author],
						post,
						url: post.url
					};
				}
				if (!item) continue;
				const t = item.createdAt ? new Date(item.createdAt).getTime() : NaN;
				if (!isNaN(t)) oldest = Math.min(oldest, t);
				// The same notification in several tabs: same id; or, for posts, same post; or a
				// grouping of the same action on the same post whose people are already listed
				const key = c.itemType === 'TimelineTweet' ? 'post:' + item.id : 'n:' + item.id;
				if (seen.has(key)) continue;
				const handles = item.users.map((x: any) => x.handle);
				const dup = items.find(
					(o) =>
						o.type === item.type &&
						(o.post?.id ?? o.url) === (item.post?.id ?? item.url) &&
						handles.every((h: string) => o.users.some((x: any) => x.handle === h))
				);
				if (dup) continue;
				seen.add(key);
				item._s = Number(e.sortIndex);
				item._t = t;
				items.push(item);
			}
		}
		return true;
	};
	const isTl = (r: { url(): string }) => r.url().split('?')[0]!.endsWith('/NotificationsTimeline');
	const next = async (ms: number) => {
		try {
			return ingest(await (await page.waitForResponse(isTl, { timeout: ms })).json());
		} catch {
			return false;
		}
	};
	const readTab = async (first: boolean) => {
		if (!first || !(await next(20000))) {
			if (first) {
				await page.reload();
				if (!(await next(25000)))
					throw new Error(
						loggedOut()
							? NOT_LOGGED_IN
							: 'X sent no notifications: is the owner logged in to x.com?'
					);
			} else if (!(await next(15000))) return;
		}
		const cells = page.locator('[data-testid="cellInnerDiv"]');
		let idle = 0;
		const startOldest = () => oldest;
		while (oldest >= since.getTime() && items.length < MAX * 2 && idle < 30) {
			const before = startOldest();
			try {
				await cells.last().scrollIntoViewIfNeeded();
			} catch {}
			if (await next(700)) idle = oldest < before ? 0 : idle + 5;
			else idle++;
		}
	};

	await page.goto('https://x.com/notifications');
	if (loggedOut()) throw new Error(NOT_LOGGED_IN);
	if (await isModern()) {
		// The 2026 app: the All tab read from the page. Each row is an article whose label is X's
		// line; times are the row's short date ("5h", "Dec 8"); unread is not shown.
		const MONTHS = 'JanFebMarAprMayJunJulAugSepOctNovDec';
		const when = (s: string) => {
			const rel = s.match(/(?:^|\s)(\d{1,2})([smhd])(?=\s|$)/);
			const abs = s.match(
				/(?:^|\s)(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{1,2})(?:, (\d{4}))?(?=\s|$)/
			);
			if (rel && (!abs || (rel.index ?? 0) < (abs.index ?? 0))) {
				const unit = { s: 1e3, m: 6e4, h: 36e5, d: 864e5 }[rel[2] as 's'];
				return new Date(now.getTime() - Number(rel[1]) * unit);
			}
			if (!abs) return null;
			const y = abs[3] ? Number(abs[3]) : now.getFullYear();
			let d = new Date(y, MONTHS.indexOf(abs[1]!) / 3, Number(abs[2]));
			if (!abs[3] && d.getTime() > now.getTime())
				d = new Date(y - 1, MONTHS.indexOf(abs[1]!) / 3, Number(abs[2]));
			return d;
		};
		const kind = (line: string, people: number) => {
			const l = line.toLowerCase();
			if (/\bfollowed you\b/.test(l)) return 'follow';
			if (/\bliked\b/.test(l)) return 'like';
			if (/\breposted\b/.test(l)) return 'repost';
			if (/\bquoted\b/.test(l)) return 'quote';
			if (/\brepl(ied|ying)\b/.test(l)) return 'reply';
			if (/^recent post from|^your |^we’re |^we're /i.test(line) || people !== 1) return 'other';
			return 'mention';
		};
		try {
			await page.waitForSelector('main article', { timeout: 20000 });
		} catch {
			throw new Error(
				loggedOut() ? NOT_LOGGED_IN : 'X sent no notifications: is the owner logged in to x.com?'
			);
		}
		await page.waitForTimeout(800);
		let idle = 0;
		while (oldest >= since.getTime() && items.length < MAX && idle < 4) {
			pages++;
			let fresh = 0;
			for (const a of findAll(
				snapTree(await page.locator('main').first().ariaSnapshot()),
				'article'
			)) {
				const all = `${flat(a)} ${a.value}`;
				const line = (a.name || all).split(' Verified account').join('').trim();
				const people: any[] = [];
				for (const k of a.kids) {
					const h = k.url && /^\/[A-Za-z0-9_]{1,15}$/.test(k.url) ? k.url.slice(1) : null;
					if (!h || people.some((p) => p.handle === h)) continue;
					if (k.kids.some((c) => c.role === 'img' && c.name.startsWith('@')))
						people.push({ handle: h, name: null, verified: false, avatar: null });
				}
				for (const p of people)
					p.name =
						a.kids.find(
							(k) => k.role === 'link' && k.url === '/' + p.handle && !k.name.startsWith('@')
						)?.name ?? null;
				const d = when(all);
				const type = kind(line, people.length);
				const key = `${type}:${people.map((p) => p.handle).join(',')}:${line.slice(0, 80)}`;
				if (seen.has(key)) continue;
				seen.add(key);
				fresh++;
				const t = d ? d.getTime() : NaN;
				if (!isNaN(t)) oldest = Math.min(oldest, t);
				items.push({
					id: key,
					type,
					text: line,
					createdAt: d ? d.toISOString() : null,
					users: people.slice(0, 5),
					post: null,
					url: type === 'follow' && people[0] ? `https://x.com/${people[0].handle}` : null,
					_t: t,
					_s: 0
				});
			}
			idle = fresh ? 0 : idle + 1;
			if (oldest >= since.getTime() && items.length < MAX && idle < 4) await scrollMore();
		}
		const out = items
			.filter((i) => isNaN(i._t) || i._t >= since.getTime())
			.slice(0, MAX)
			.map(({ _t, _s, ...i }) => ({ ...i, unread: false }));
		const counts: Record<string, number> = {};
		for (const i of out) counts[i.type] = (counts[i.type] ?? 0) + 1;
		return {
			since: since.toISOString(),
			returned: out.length,
			unread: 0,
			counts,
			pagesFetched: pages,
			notifications: out
		};
	}
	await readTab(true);
	// Priority and Mentions: X's other tabs, merged (Priority has groupings All lacks)
	for (const tab of ['priority', 'mentions']) {
		oldest = Infinity;
		try {
			await page.locator(`a[href="/notifications/${tab}"]`).first().click();
			await readTab(false);
		} catch {}
	}

	const out = items
		.filter((i) => isNaN(i._t) || i._t >= since.getTime())
		.sort((a, b) => (b._t || 0) - (a._t || 0))
		.slice(0, MAX)
		.map(({ _t, _s, ...i }) => ({ ...i, unread: _s > unreadAbove }));
	const counts: Record<string, number> = {};
	for (const i of out) counts[i.type] = (counts[i.type] ?? 0) + 1;
	return {
		since: since.toISOString(),
		returned: out.length,
		unread: out.filter((i: any) => i.unread).length,
		counts,
		pagesFetched: pages,
		notifications: out
	};
}
