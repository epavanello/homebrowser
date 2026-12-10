/**
 * x.thread: one X post with its media, quoted post, the posts it replies to and its most relevant
 * replies as a tree, read from X's own TweetDetail GraphQL responses. Read only.
 */
type Input = { url: string; maxReplies?: number };

export default async function run(page: Page, input: Input) {
	const raw = String(input.url ?? '').trim();
	const id = raw.match(/status(?:es)?\/(\d{5,25})/)?.[1] ?? (raw.match(/^\d{5,25}$/) ? raw : null);
	if (!id)
		throw new Error(`"${raw}" is not an X post: give https://x.com/name/status/123… or its id.`);
	const MAX = Math.max(0, Math.min(Math.floor(Number(input.maxReplies ?? 20)), 100));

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

	let focal: any = null;
	const context: any[] = [];
	const replies = new Map<string, any>();
	const order: string[] = [];
	let pages = 0;
	let tombstone: string | null = null;
	const take = (ic: any) => {
		if (!ic || ic.itemType !== 'TimelineTweet' || ic.promotedMetadata) return;
		const r = ic.tweet_results?.result;
		if (r?.__typename === 'TweetTombstone') {
			if (!focal) tombstone = r.tombstone?.text?.text ?? 'This post is unavailable.';
			return;
		}
		const t = unwrap(r);
		const post = shape(t);
		if (!post) return;
		if (post.id === id) {
			focal = post;
			return;
		}
		const parent = t.legacy?.in_reply_to_status_id_str ?? null;
		if (!focal) {
			if (!context.some((p) => p.id === post.id)) context.push(post);
			return;
		}
		if (!parent || replies.has(post.id)) return;
		post.parentId = parent;
		replies.set(post.id, post);
		order.push(post.id);
	};
	const ingest = (data: any) => {
		const ins = data?.data?.threaded_conversation_with_injections_v2?.instructions;
		if (!ins) return false;
		pages++;
		for (const i of ins)
			for (const e of i.entries ?? (i.entry ? [i.entry] : [])) {
				const c = e.content ?? {};
				if (c.itemContent) take(c.itemContent);
				for (const it of c.items ?? []) take(it.item?.itemContent);
			}
		for (const it of ins.flatMap((i: any) => i.moduleItems ?? [])) take(it.item?.itemContent);
		return true;
	};
	const next = async (ms: number) => {
		try {
			return ingest(await (await page.waitForResponse(gql('TweetDetail'), { timeout: ms })).json());
		} catch {
			return false;
		}
	};

	await page.goto(`https://x.com/i/status/${id}`);
	if (await isModern()) {
		// The 2026 app: posts read from the page in order (before the post: context; after it:
		// replies, flat, since the page does not say which reply answers which)
		const top: any[] = [];
		await readDom(
			(p) => {
				if (p.promoted) return;
				delete p.promoted;
				delete p.pinned;
				delete p.repostedBy;
				if (p.id === id) focal = p;
				else if (!focal) context.push(p);
				else if (top.length < MAX)
					top.push({ ...p, op: p.author.handle === focal.author.handle, replies: [] });
			},
			() => !!focal && (top.length >= MAX || top.length >= (focal.metrics.replies ?? 0)),
			3
		);
		if (!focal) {
			if (loggedOut()) throw new Error(NOT_LOGGED_IN);
			throw new Error(`Post ${id} was not found (deleted, or from a protected account).`);
		}
		const f: any = focal;
		return {
			post: f,
			context,
			replies: top,
			returned: top.length,
			more: (f.metrics.replies ?? 0) > top.length
		};
	}
	if (!(await next(20000))) {
		if (loggedOut()) throw new Error(NOT_LOGGED_IN);
		await page.reload();
		if (!(await next(25000))) {
			if (loggedOut()) throw new Error(NOT_LOGGED_IN);
			throw new Error('X sent no conversation for this post: is the owner logged in to x.com?');
		}
	}
	if (!focal)
		throw new Error(
			tombstone ?? `Post ${id} was not found (deleted, or from a protected account).`
		);

	const topLevel = () => order.filter((k) => replies.get(k).parentId === id).length;
	const cells = page.locator('[data-testid="cellInnerDiv"]');
	let idle = 0;
	while (topLevel() < MAX && idle < 25 && (focal.metrics.replies ?? 0) > topLevel()) {
		try {
			await cells.last().scrollIntoViewIfNeeded();
		} catch {}
		if (await next(700)) idle = 0;
		else idle++;
	}

	// Build the tree: replies to replies go under their parent, in X's order
	const op = focal.author.handle;
	const nodes = new Map<string, any>();
	for (const k of order) {
		const { parentId, ...p } = replies.get(k);
		nodes.set(k, { ...p, op: p.author.handle === op, replies: [], _parent: parentId });
	}
	const roots: any[] = [];
	for (const k of order) {
		const n = nodes.get(k);
		const parent = nodes.get(n._parent);
		delete n._parent;
		if (parent) parent.replies.push(n);
		else if (replies.get(k).parentId === id) roots.push(n);
	}
	const top = roots.slice(0, MAX);
	let count = 0;
	const walk = (n: any) => {
		count++;
		n.replies.forEach(walk);
	};
	top.forEach(walk);

	return {
		post: focal,
		context,
		replies: top,
		returned: count,
		more: (focal.metrics.replies ?? 0) > count
	};
}
