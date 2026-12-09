/**
 * x.post: publishes on X through the owner's own composer (x.com): one post or a thread, with
 * images or a video, as a reply, quoting a post, or into an X Community. ACTS: it posts.
 *
 * Everything is checked before the composer is touched (X's rules, as DevPost enforces them
 * through the API): text length (weighted like X: URLs 23, CJK and emoji 2), at most four images
 * or one video/GIF per post, no mixing, reply-only options with replies, and so on. The whole
 * thread is typed into one composer and published with a single click, so a refused post never
 * leaves half a thread behind. `dryRun` fills everything and stops before that click.
 * `schedule` sets a date in X's own Schedule dialog: the click then schedules instead of posting.
 */
type Media = { url: string; type?: 'image' | 'gif' | 'video' };
type Post = { text?: string; media?: Media[] };
type Input = {
	posts: Post[];
	split?: boolean;
	numbering?: boolean;
	replyTo?: string;
	quote?: string;
	community?: string;
	replySettings?: 'everyone' | 'following' | 'verified' | 'mentioned';
	longPosts?: boolean;
	schedule?: string;
	dryRun?: boolean;
};

export default async function run(page: Page, input: Input) {
	const LIMIT = input.longPosts ? 25000 : 280;
	const TYPE_MAX = 5000;
	const MAX_THREAD = 25;
	const problems: string[] = [];

	// ── X's length rule (twitter-text v3, simplified): URLs 23, wide characters and emoji 2 ──
	const URL_RE =
		/https?:\/\/[^\s]+|\b(?:[a-z0-9-]+\.)+(?:com|org|net|io|dev|co|ai|app|it|de|fr|uk|me|ly|gg|tv)\b(?:\/[^\s]*)?/gi;
	const narrow = (cp: number) =>
		(cp >= 0 && cp <= 4351) ||
		(cp >= 8192 && cp <= 8205) ||
		(cp >= 8208 && cp <= 8223) ||
		(cp >= 8242 && cp <= 8247);
	const weighted = (text: string) => {
		let length = 0;
		const rest = text.replace(URL_RE, () => {
			length += 23;
			return '';
		});
		const chars = Array.from(rest);
		for (let i = 0; i < chars.length; i++) {
			const cp = chars[i]!.codePointAt(0)!;
			if (/\p{Extended_Pictographic}/u.test(chars[i]!)) {
				length += 2;
				// one emoji: its joiners, variation selectors and skin tones count with it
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

	/** Splits a long text into thread posts: paragraphs, then sentences, then words */
	const splitText = (text: string, max: number): string[] => {
		const out: string[] = [];
		let current = '';
		const push = () => {
			if (current.trim()) out.push(current.trim());
			current = '';
		};
		const pieces = text
			.split(/\n{2,}/)
			.flatMap((para, i) => [
				...(i ? ['\n\n'] : []),
				...(para.match(/[^.!?…]+[.!?…]+["')\]]*\s*|[^.!?…]+$/g) ?? [para])
			]);
		for (const piece of pieces) {
			if (piece === '\n\n') {
				if (current) current += '\n\n';
				continue;
			}
			if (weighted(current + piece) <= max) {
				current += piece;
				continue;
			}
			push();
			if (weighted(piece) <= max) {
				current = piece.trimStart();
				continue;
			}
			for (const word of piece.split(/(\s+)/)) {
				if (weighted(current + word) <= max) current += word;
				else {
					push();
					if (weighted(word) > max) throw new Error('A single word is longer than a post.');
					current = word.trimStart();
				}
			}
		}
		push();
		return out;
	};

	const idOf = (value: string | undefined, what: string) => {
		if (!value) return null;
		const id =
			value.match(/status(?:es)?\/(\d{5,25})/)?.[1] ??
			(/^\d{5,25}$/.test(value.trim()) ? value.trim() : null);
		if (!id)
			problems.push(
				`${what}: "${value}" is not a post link (https://x.com/<user>/status/<id>) or id.`
			);
		return id;
	};
	const kindOf = (m: Media): 'image' | 'gif' | 'video' => {
		if (m.type) return m.type;
		const path = (() => {
			try {
				return new URL(m.url).pathname.toLowerCase();
			} catch {
				return '';
			}
		})();
		if (/\.(mp4|mov|m4v|webm)$/.test(path)) return 'video';
		if (/\.gif$/.test(path)) return 'gif';
		return 'image';
	};

	// ── Validation (nothing touched yet) ───────────────────────────────────────────────
	const given = Array.isArray(input.posts) ? input.posts : [];
	if (!given.length) problems.push('posts: give at least one post ({ text, media }).');
	const replyId = idOf(input.replyTo, 'replyTo');
	const quoteId = idOf(input.quote, 'quote');
	const communityId = input.community
		? (input.community.match(/communities\/(\d+)/)?.[1] ??
			(/^\d+$/.test(input.community.trim()) ? input.community.trim() : null))
		: null;
	if (input.community && !communityId)
		problems.push(
			`community: "${input.community}" is not a community link (https://x.com/i/communities/<id>) or id.`
		);
	if (replyId && quoteId)
		problems.push('replyTo and quote: choose one (a reply cannot quote another post here).');
	if (communityId && (replyId || quoteId))
		problems.push(
			'community: a reply or a quote goes where its parent is; post into a community as a new post only.'
		);
	if (replyId && input.replySettings)
		problems.push('replySettings: only a new post chooses who can reply, not a reply.');

	const posts: { text: string; media: Media[] }[] = [];
	given.forEach((p, i) => {
		const text = String(p.text ?? '')
			.replace(/\r\n/g, '\n')
			.trim();
		const media = Array.isArray(p.media) ? p.media : [];
		const at = given.length > 1 ? `posts[${i}]` : 'post';
		if (!text && !media.length) problems.push(`${at}: empty (give text, media or both).`);
		for (const m of media) {
			if (!/^https:\/\//.test(String(m?.url ?? '')))
				problems.push(
					`${at}: media URLs must be public https links (got "${String(m?.url ?? '')}").`
				);
		}
		const kinds = media.map(kindOf);
		const moving = kinds.filter((k) => k !== 'image').length;
		if (moving > 1 || (moving === 1 && media.length > 1))
			problems.push(`${at}: X takes up to four images, or one video or GIF, not both.`);
		if (media.length > 4) problems.push(`${at}: at most 4 images per post (got ${media.length}).`);
		const length = weighted(text);
		if (length > LIMIT && !input.split)
			problems.push(
				`${at}: ${length} characters as X counts them (URLs 23, emoji 2), the limit is ${LIMIT}${input.longPosts ? '' : ' (25,000 with longPosts for Premium accounts)'}; shorten it or set split: true.`
			);
		if (length > LIMIT && input.split) {
			const parts = splitText(text, LIMIT - (input.numbering ? 8 : 0));
			parts.forEach((part, j) => posts.push({ text: part, media: j === 0 ? media : [] }));
		} else posts.push({ text, media });
	});
	if (input.numbering && posts.length > 1)
		posts.forEach((p, i) => (p.text = `${p.text} ${i + 1}/${posts.length}`));
	for (const [i, p] of posts.entries())
		if (p.text.length > TYPE_MAX)
			problems.push(`posts[${i}]: at most ${TYPE_MAX} characters per post through the browser.`);
	if (posts.length > MAX_THREAD)
		problems.push(`A thread has at most ${MAX_THREAD} posts (got ${posts.length}).`);
	// ── schedule: a date and time, with a zone (Z, +01:00) or in the browser's own zone ──
	let when: { fields: number[]; offset: number | null } | null = null;
	if (input.schedule) {
		const m = String(input.schedule)
			.trim()
			.match(
				/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/
			);
		if (!m) {
			problems.push(
				`schedule: "${input.schedule}" is not a date and time: use 2026-11-20T09:30 (the browser's time zone) or 2026-11-20T09:30+01:00.`
			);
		} else {
			const fields = m.slice(1, 6).map(Number);
			const zone = m[6];
			const offset = !zone
				? null
				: zone === 'Z'
					? 0
					: (zone[0] === '-' ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(-2)));
			const utc = Date.UTC(fields[0]!, fields[1]! - 1, fields[2]!, fields[3]!, fields[4]!);
			const at = utc - (offset ?? 0) * 60000;
			const slack = offset === null ? 14 * 3600e3 : 0; // zone unknown until the dialog opens
			if (isNaN(utc) || fields[1]! < 1 || fields[1]! > 12 || fields[2]! < 1 || fields[2]! > 31)
				problems.push(`schedule: "${input.schedule}" is not a valid date.`);
			else if (at + slack < Date.now() + 5 * 60000)
				problems.push('schedule: the time must be at least 5 minutes in the future.');
			else if (at - slack > Date.now() + 540 * 86400e3)
				problems.push('schedule: X schedules at most about 18 months ahead.');
			else when = { fields, offset };
		}
	}
	if (problems.length) throw new Error('Nothing was posted. ' + problems.join(' '));

	// ── The composer ───────────────────────────────────────────────────────────────────
	// Two composers are in the wild: the classic one (data-testid attributes) and X's 2026 redesign
	// (ARIA names and plain textareas only). `modern` is read once the composer is open.
	const D = '[role="dialog"] ';
	const composer = () =>
		page
			.locator(
				'[role="dialog"]:has(textarea), [role="dialog"]:has([data-testid="tweetTextarea_0"])'
			)
			.last();
	let modern = false;
	const box = (i: number) =>
		modern
			? composer().locator('textarea').nth(i)
			: page.locator(`${D}[data-testid="tweetTextarea_${i}"]`);
	/** The composer's main button: Post, Reply or Schedule (with "all" for a thread) */
	const postButton = async () => {
		if (!modern) return page.locator(`${D}[data-testid="tweetButton"]`);
		for (const name of ['Post all', 'Post', 'Reply all', 'Reply', 'Schedule all', 'Schedule']) {
			const button = composer().getByRole('button', { name, exact: true });
			if (await button.count()) return button.last();
		}
		return composer().getByRole('button', { name: 'Post', exact: true });
	};
	const notes: string[] = [];
	let communityName: string | null = null;

	if (communityId) {
		await page.goto(`https://x.com/i/communities/${communityId}`);
		const heading = page.locator('main h2').first();
		try {
			await heading.waitFor({ timeout: 20000 });
		} catch {
			throw new Error(
				'Nothing was posted. The community page did not load: is the owner logged in to x.com?'
			);
		}
		communityName = (await heading.innerText()).trim();
	}

	if (replyId || quoteId) {
		const id = (replyId ?? quoteId)!;
		await page.goto(`https://x.com/i/status/${id}`);
		const target = page.locator(`article:has(a[href$="/status/${id}"])`).first();
		try {
			await target.waitFor({ timeout: 20000 });
		} catch {
			throw new Error(
				`Nothing was posted. Post ${id} did not load (deleted, protected, or the owner is not logged in).`
			);
		}
		if (replyId) {
			const reply = target.locator('[data-testid="reply"], button[aria-label$="Reply"]').first();
			if (!(await reply.isEnabled()))
				throw new Error(
					'Nothing was posted. The author limits who can reply to this post, and the owner is not allowed.'
				);
			await reply.click();
		} else {
			await target.locator('[data-testid="retweet"], button[aria-label$="Repost"]').first().click();
			await page.getByRole('menuitem', { name: 'Quote' }).click();
		}
	} else {
		await page.goto('https://x.com/compose/post');
	}
	try {
		await page
			.locator(`${D}[data-testid="tweetTextarea_0"], ${D}textarea`)
			.first()
			.waitFor({ timeout: 20000 });
		modern = (await page.locator(`${D}[data-testid="tweetTextarea_0"]`).count()) === 0;
	} catch {
		throw new Error(
			'Nothing was posted. The X composer did not open: is the owner logged in to x.com?'
		);
	}

	if (communityName) {
		await page.locator(D).getByRole('button', { name: 'Choose audience' }).first().click();
		const item = page.getByRole('menuitem').filter({ hasText: communityName });
		if (!(await item.count())) {
			await page.keyboard.press('Escape');
			throw new Error(
				`Nothing was posted. "${communityName}" is not in the owner's communities on X: join it first.`
			);
		}
		await item.first().click();
	}

	if (input.replySettings && input.replySettings !== 'everyone') {
		const labels: Record<string, string[]> = {
			following: ['Accounts you follow'],
			verified: ['Checkmark users', 'Verified accounts'],
			mentioned: ['Only accounts you mention']
		};
		let opener = page.locator(D).getByRole('button', { name: 'Everyone can reply' });
		if (!(await opener.count()))
			opener = page.locator(D).getByRole('button', { name: 'Who can reply' });
		if (!(await opener.count()))
			throw new Error('Nothing was posted. X shows no "who can reply" choice here.');
		await opener.first().click();
		let chosen = false;
		for (const name of labels[input.replySettings]!) {
			const radio = page.getByRole('radio', { name, exact: true });
			if (await radio.count()) {
				await radio.first().click();
				chosen = true;
				break;
			}
		}
		if (!chosen) {
			await page.keyboard.press('Escape');
			throw new Error(
				`Nothing was posted. X did not offer the "${input.replySettings}" reply setting.`
			);
		}
	}

	const waitReady = async (what: string) => {
		for (let i = 0; i < 180; i++) {
			if (await (await postButton()).isEnabled()) return;
			await page.waitForTimeout(1000);
		}
		throw new Error(
			`Nothing was posted. X keeps the Post button disabled after ${what} (too long, or media still processing).`
		);
	};

	for (const [i, post] of posts.entries()) {
		if (i > 0) {
			const add = page.locator(
				`${D}[data-testid="addButton"], ${D}button[aria-label="Add another post"]`
			);
			if (!(await add.count()))
				throw new Error(
					'Nothing was posted. X offers no "add post" button here (threads are not available for this audience).'
				);
			await add.first().click();
			await box(i).waitFor({ timeout: 10000 });
		}
		if (post.text) await box(i).fill(post.text);
		else await box(i).click();
		if (post.media.length) {
			await page
				.locator(`${D}input[data-testid="fileInput"], ${D}input[type="file"]`)
				.first()
				.setInputFiles(post.media.map((m) => m.url));
			await waitReady(`attaching the media of post ${i + 1}`);
		}
	}
	await waitReady('typing the text');

	// ── Schedule: X's own dialog (Month, Day, Year, Hour, Minute in the browser's zone) ──
	let scheduledFor: string | null = null;
	let scheduledAt: number | null = null;
	const two = (n: number) => String(n).padStart(2, '0');
	const MONTH_NAMES = [
		'January',
		'February',
		'March',
		'April',
		'May',
		'June',
		'July',
		'August',
		'September',
		'October',
		'November',
		'December'
	];
	if (when && modern) {
		// The redesign: a calendar (month pages, one button per day), a 24 h time field and the
		// browser's zone written as "GMT+1"
		const opener = composer().locator('button[aria-label="Schedule post"]');
		if (!(await opener.count()))
			throw new Error('Nothing was posted. X offers no Schedule button in this composer.');
		await opener.first().click();
		const panel = page
			.locator('[role="dialog"]')
			.filter({ hasText: 'View Scheduled Posts' })
			.last();
		const time = panel.getByRole('textbox', { name: 'Enter a time' });
		try {
			await time.waitFor({ timeout: 10000 });
		} catch {
			throw new Error('Nothing was posted. X changed its Schedule dialog (no time field).');
		}
		const zone = /GMT(?:([+-])(\d{1,2})(?::?(\d{2}))?)?/.exec(await panel.innerText());
		if (!zone) {
			await page.keyboard.press('Escape');
			throw new Error(
				"Nothing was posted. Could not read the browser's time zone in X's Schedule dialog."
			);
		}
		const browserOffset =
			(zone[1] === '-' ? -1 : 1) * (Number(zone[2] ?? 0) * 60 + Number(zone[3] ?? 0));
		let fields = when.fields;
		if (when.offset !== null) {
			const at =
				Date.UTC(fields[0]!, fields[1]! - 1, fields[2]!, fields[3]!, fields[4]!) -
				when.offset * 60000;
			const local = new Date(at + browserOffset * 60000);
			fields = [
				local.getUTCFullYear(),
				local.getUTCMonth() + 1,
				local.getUTCDate(),
				local.getUTCHours(),
				local.getUTCMinutes()
			];
		}
		const [y, mo, d, h, mi] = fields as [number, number, number, number, number];
		scheduledAt = Date.UTC(y, mo - 1, d, h, mi) - browserOffset * 60000;
		const month = `${MONTH_NAMES[mo - 1]} ${y}`;
		for (let i = 0; i < 24; i++) {
			if (await panel.getByRole('button', { name: month, exact: true }).count()) break;
			const next = panel.getByRole('button', {
				name: 'Next month',
				exact: true
			});
			if (!(await next.count()) || !(await next.isEnabled())) break;
			await next.click();
			await page.waitForTimeout(250);
		}
		const weekday = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][
			new Date(Date.UTC(y, mo - 1, d)).getUTCDay()
		];
		const day = panel.getByRole('button', {
			name: `${weekday}, ${MONTH_NAMES[mo - 1]} ${d}, ${y}`,
			exact: true
		});
		if (!(await day.count()) || !(await day.isEnabled())) {
			await page.keyboard.press('Escape');
			throw new Error(
				`Nothing was posted. X refuses ${y}-${two(mo)}-${two(d)} as a schedule date: it must be in the future and within about 18 months.`
			);
		}
		await day.first().click();
		await time.fill(`${two(h)}:${two(mi)}`);
		await time.press('Tab');
		const confirm = panel.getByRole('button', {
			name: 'Schedule',
			exact: true
		});
		if (!(await confirm.isEnabled())) {
			await page.keyboard.press('Escape');
			throw new Error(
				'Nothing was posted. X refuses this schedule time: it must be in the future and within about 18 months.'
			);
		}
		await confirm.click();
		const fmt = `${y}-${two(mo)}-${two(d)}T${two(h)}:${two(mi)}`;
		scheduledFor = fmt;
		await waitReady('setting the schedule');
		// X shows what it understood ("Will send on Sat, Dec 12, 2026 at 9:30 AM")
		const shown = (await composer().innerText()).match(/Will send on [^\n]+/)?.[0];
		notes.push(`${shown ?? `Will send on ${fmt}`} (the browser's time zone, ${zone[0]}).`);
	}
	if (when && !modern) {
		const option = page.locator(`${D}[data-testid="scheduleOption"]`);
		if (!(await option.count()))
			throw new Error('Nothing was posted. X offers no Schedule button in this composer.');
		await option.first().click();
		const confirm = page.locator('[data-testid="scheduledConfirmationPrimaryAction"]');
		await confirm.waitFor({ timeout: 10000 });
		const pickers = page.locator('[role="dialog"] select');
		if ((await pickers.count()) < 5)
			throw new Error(
				'Nothing was posted. X changed its Schedule dialog (no date and time pickers).'
			);
		const selected = async (i: number) => {
			const snap = await pickers.nth(i).ariaSnapshot();
			return snap.match(/option "([^"]+)" \[selected\]/)?.[1] ?? '';
		};
		const MONTHS = [
			'january',
			'february',
			'march',
			'april',
			'may',
			'june',
			'july',
			'august',
			'september',
			'october',
			'november',
			'december'
		];
		const browserNow = [
			Number(await selected(2)),
			MONTHS.indexOf((await selected(0)).toLowerCase()) + 1,
			Number(await selected(1)),
			Number(await selected(3)),
			Number(await selected(4))
		];
		let fields = when.fields;
		// X proposes "now + 1 hour" in the browser's zone: that gives the zone's offset
		const shown = Date.UTC(
			browserNow[0]!,
			browserNow[1]! - 1,
			browserNow[2]!,
			browserNow[3]!,
			browserNow[4]!
		);
		if (isNaN(shown) || browserNow[1]! < 1)
			throw new Error(
				'Nothing was posted. Could not read the date X proposes in its Schedule dialog.'
			);
		const browserOffset = Math.round((shown - (Date.now() + 3600e3)) / (15 * 60000)) * 15;
		if (when.offset !== null) {
			const at =
				Date.UTC(fields[0]!, fields[1]! - 1, fields[2]!, fields[3]!, fields[4]!) -
				when.offset * 60000;
			const local = new Date(at + browserOffset * 60000);
			fields = [
				local.getUTCFullYear(),
				local.getUTCMonth() + 1,
				local.getUTCDate(),
				local.getUTCHours(),
				local.getUTCMinutes()
			];
		}
		scheduledAt =
			Date.UTC(fields[0]!, fields[1]! - 1, fields[2]!, fields[3]!, fields[4]!) -
			browserOffset * 60000;
		const pick = async (i: number, values: string[]) => {
			for (const v of values) {
				try {
					await pickers.nth(i).selectOption(v);
					return;
				} catch {}
			}
			await page.keyboard.press('Escape');
			throw new Error(`Nothing was posted. X's Schedule dialog does not offer "${values[0]}".`);
		};
		const [y, mo, d, h, mi] = fields as [number, number, number, number, number];
		await pick(2, [String(y)]);
		await pick(0, [MONTHS[mo - 1]!.replace(/^./, (c) => c.toUpperCase()), String(mo)]);
		await pick(1, [String(d)]);
		await pick(3, [two(h), String(h)]);
		await pick(4, [two(mi), String(mi)]);
		const summary = (await page.locator('[role="dialog"]').last().innerText()).match(
			/Will send on [^\n]+/
		)?.[0];
		if (!(await confirm.isEnabled())) {
			await page.keyboard.press('Escape');
			throw new Error(
				`Nothing was posted. X refuses this schedule time${summary ? ` (${summary})` : ''}: it must be in the future and within about 18 months.`
			);
		}
		await confirm.click();
		const fmt = `${y}-${two(mo)}-${two(d)}T${two(h)}:${two(mi)}`;
		scheduledFor = fmt;
		notes.push(`${summary ?? 'Will send on ' + fmt} (the browser's time zone).`);
		await waitReady('setting the schedule');
	}

	if (input.dryRun) {
		return {
			status: 'dry_run',
			scheduledFor,
			scheduledAt: scheduledAt === null ? null : new Date(scheduledAt).toISOString(),
			url: null,
			posts: posts.map((p) => ({
				id: null,
				url: null,
				text: p.text,
				media: p.media.length
			})),
			replyTo: replyId,
			quote: quoteId,
			community: communityName,
			notes: ['Everything is filled in; nothing was posted (dryRun).', ...notes]
		};
	}

	// ── Scheduled: one click, X stores the post (or thread) to send at that time ────────
	if (when) {
		await (await postButton()).click();
		await page
			.waitForResponse(
				(r) => /\/graphql\/[^/]+\/Create\w*Schedul\w*$/.test(r.url().split('?')[0]!),
				{
					timeout: 60000
				}
			)
			.catch(() => null);
		// Confirm from X's own list of scheduled posts: same text, closest time. The composer
		// fetched the list before scheduling too, so read every list X sends, and reload if needed.
		const first = posts[0]!.text.trim();
		const isList = (r: { url(): string }) =>
			r.url().split('?')[0]!.endsWith('/FetchScheduledTweets');
		const find = (list: any[]) =>
			list
				.filter((x) => String(x.tweet_create_request?.status ?? '').trim() === first)
				.sort(
					(x, y) =>
						Math.abs(Number(x.scheduling_info?.execute_at) - scheduledAt!) -
						Math.abs(Number(y.scheduling_info?.execute_at) - scheduledAt!)
				)[0];
		let match: any = null;
		for (let attempt = 0; attempt < 3 && !match; attempt++) {
			if (attempt === 0) await page.goto('https://x.com/compose/post/unsent/scheduled');
			else await page.reload();
			let r = await page.waitForResponse(isList, { timeout: 20000 }).catch(() => null);
			while (r && !match) {
				const list = (await r.json().catch(() => null))?.data?.viewer?.scheduled_tweet_list ?? [];
				match = find(list);
				if (!match) r = await page.waitForResponse(isList, { timeout: 1500 }).catch(() => null);
			}
		}
		if (!match)
			throw new Error(
				'X did not list the scheduled post. Check https://x.com/compose/post/unsent/scheduled before retrying.'
			);
		return {
			status: 'scheduled',
			scheduledFor,
			scheduledAt: new Date(Number(match.scheduling_info?.execute_at)).toISOString(),
			url: null,
			posts: posts.map((p, i) => ({
				id: i === 0 ? String(match.rest_id) : null,
				url: null,
				text: p.text,
				media: p.media.length
			})),
			replyTo: replyId,
			quote: quoteId,
			community: communityName,
			notes: [
				...notes,
				`Scheduled id ${match.rest_id}: x.scheduled lists it, x.delete with scheduled cancels it.`
			]
		};
	}

	// ── Publish: one click, X creates every post of the thread in order ───────────────
	await (await postButton()).click();
	const created: { id: string; url: string; text: string; media: number }[] = [];
	for (let i = 0; i < posts.length; i++) {
		let data: any;
		try {
			const r = await page.waitForResponse(
				(r) => /\/(CreateTweet|CreateNoteTweet)$/.test(r.url().split('?')[0]!),
				{ timeout: 90000 }
			);
			data = await r.json();
		} catch {
			throw new Error(
				`X did not confirm post ${i + 1} of ${posts.length} in time. Check the profile before retrying: ${created.length} confirmed so far.`
			);
		}
		const result =
			data?.data?.create_tweet?.tweet_results?.result ??
			data?.data?.notetweet_create?.tweet_results?.result;
		if (!result?.rest_id) {
			const message = data?.errors?.[0]?.message ?? 'no post id in the answer';
			throw new Error(
				`X refused post ${i + 1} of ${posts.length}: ${message}. ${created.length} were posted before it.`
			);
		}
		const handle =
			result.core?.user_results?.result?.core?.screen_name ??
			result.core?.user_results?.result?.legacy?.screen_name;
		created.push({
			id: result.rest_id,
			url: handle
				? `https://x.com/${handle}/status/${result.rest_id}`
				: `https://x.com/i/status/${result.rest_id}`,
			text: posts[i]!.text,
			media: posts[i]!.media.length
		});
	}
	return {
		status: 'posted',
		scheduledFor: null,
		scheduledAt: null,
		url: created[0]!.url,
		posts: created,
		replyTo: replyId,
		quote: quoteId,
		community: communityName,
		notes
	};
}
