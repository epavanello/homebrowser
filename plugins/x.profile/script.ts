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

	// 1. The profile: UserByScreenName answers as the page loads
	await page.goto(
		`https://x.com/${handle}${tab === 'replies' ? '/with_replies' : tab === 'media' ? '/media' : ''}`
	);
	if (await isModern()) {
		// The 2026 app: the header and posts are read from the page (counts as X rounds them)
		const main = page.locator('main').first();
		try {
			await page.waitForSelector('main [role="tablist"]', { timeout: 15000 });
		} catch {
			throw new Error(`@${handle} does not exist or is unavailable (suspended or deactivated).`);
		}
		await page.waitForTimeout(500);
		const nodes: SNode[] = [];
		const pre = (ns: SNode[]): boolean => {
			for (const n of ns) {
				if (n.role === 'tablist') return true;
				nodes.push(n);
				if (pre(n.kids)) return true;
			}
			return false;
		};
		pre(snapTree(await main.ariaSnapshot()));
		const lines = (await main.innerText())
			.split('\n')
			.map((s) => s.trim())
			.filter(Boolean);
		const at = lines.findIndex((l) => l.toLowerCase() === '@' + handle.toLowerCase());
		const realHandle = at >= 0 ? lines[at]!.slice(1) : handle;
		const count = (word: string) => {
			const l = lines.find((x) => new RegExp('^[\\d.,]+[KMB]? ' + word + '$', 'i').test(x));
			return l ? abbrev(l) : null;
		};
		const site = nodes.find(
			(n) => n.role === 'link' && /^https?:/.test(n.url ?? '') && n.name && !/^[@#]/.test(n.name)
		);
		const joinedLine = lines.find((l) => /^Joined /.test(l));
		const end = lines.findIndex((l, i) => i > at && (/^Joined /.test(l) || /Following$/.test(l)));
		const middle = lines
			.slice(at + 1, end < 0 ? at + 1 : end)
			.filter((l) => l !== 'Follows you' && l !== site?.name);
		// The last short line of the header is its location (X shows it under the bio)
		const location =
			middle.length > 1 && middle[middle.length - 1]!.length <= 40 ? middle.pop()! : null;
		const src = async (sel: string) =>
			(await page.locator(sel).count())
				? await page.locator(sel).first().getAttribute('src')
				: null;
		const isProtected =
			nodes.some((n) => n.role === 'button' && /protected/i.test(n.name)) ||
			lines.some((l) => /posts are protected/i.test(l));
		const youFollow = nodes.some((n) => n.role === 'button' && /^Unfollow @/.test(n.name));
		const joined = joinedLine
			? new Date(joinedLine.replace(/^Joined (\w+) (\d{4})$/, '$1 1, $2'))
			: null;
		const profile = {
			id: null,
			handle: realHandle,
			name: at > 0 ? lines[at - 1]! : null,
			url: `https://x.com/${realHandle}`,
			avatar: await src('main a[href$="/photo"] img'),
			banner: await src('main a[href$="/header_photo"] img'),
			bio: middle.join('\n'),
			location,
			website: site ? (/^https?:/.test(site.name) ? site.name : 'https://' + site.name) : null,
			joinedAt: joined && !isNaN(joined.getTime()) ? joined.toISOString() : null,
			verified: nodes.some((n) => n.role === 'button' && n.name === 'Verified account'),
			verifiedType: null,
			protected: isProtected,
			followers: count('Followers'),
			following: count('Following'),
			posts: count('posts?'),
			youFollow,
			followsYou: lines.includes('Follows you')
		};
		const posts: any[] = [];
		const slim = (p: any): any => ({
			id: p.id,
			url: p.url,
			author: p.author,
			text: p.text,
			createdAt: p.createdAt,
			metrics: {
				replies: p.metrics.replies,
				reposts: p.metrics.reposts,
				likes: p.metrics.likes,
				views: p.metrics.views
			},
			media: p.media.map((m: any) => ({
				type: m.type,
				video: m.video,
				preview: m.preview,
				link: m.link
			})),
			inReplyTo: p.inReplyTo,
			quoted: p.quoted ? slim(p.quoted) : null
		});
		if (!isProtected || youFollow)
			await readDom(
				(p) => {
					if (p.promoted) return;
					posts.push({ ...slim(p), repost: !!p.repostedBy, pinned: p.pinned });
				},
				() => posts.length >= N,
				5,
				10000
			);
		return {
			profile,
			tab,
			returned: posts.length,
			note:
				isProtected && !youFollow
					? 'Protected account: posts are visible to followers only.'
					: null,
			posts
		};
	}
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
