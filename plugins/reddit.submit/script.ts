/**
 * reddit.submit: creates a Reddit post in a subreddit with the owner's account. ACTS: it posts.
 *
 * - text and link posts go through old.reddit.com's submit form (the body is Markdown);
 * - image, gallery and video posts go through the new composer (www.reddit.com), the only one
 *   that uploads media.
 * Reddit's rules (as DevPost enforces them through the API) are checked before anything is
 * typed: title 1-300 characters, body up to 40,000, one video or up to 20 images (no mixing),
 * a link needs a URL; then the subreddit's own: the post types it accepts, its flairs (a required
 * flair must be given, an unknown one is refused with the list), and Reddit's own error messages
 * when it still refuses. `dryRun` fills everything and stops before the final button.
 */
type Input = {
	subreddit: string;
	title: string;
	kind?: 'text' | 'link' | 'image' | 'video';
	body?: string;
	url?: string;
	media?: string[];
	flair?: string;
	nsfw?: boolean;
	spoiler?: boolean;
	sendReplies?: boolean;
	dryRun?: boolean;
};

export default async function run(page: Page, input: Input) {
	const OLD = 'https://old.reddit.com';
	const NEW = 'https://www.reddit.com';
	const problems: string[] = [];
	const notes: string[] = [];

	// ── Validation (nothing touched yet) ───────────────────────────────────────────────
	const where = String(input.subreddit ?? '')
		.trim()
		.replace(/^https?:\/\/[^/]*reddit\.com/i, '')
		.replace(/^\//, '');
	// The owner's own profile (u/name) is a subreddit named u_name; its new composer lives under /user/
	const profile = where.match(/^(?:u|user)\/([A-Za-z0-9_-]{3,20})(?:[/?#]|$)/i)?.[1] ?? null;
	const sub = profile ? `u_${profile}` : where.replace(/^r\//i, '').split(/[/?#]/)[0]!;
	if (!profile && !/^[A-Za-z0-9][A-Za-z0-9_]{1,20}$/.test(sub))
		problems.push(
			`subreddit: "${input.subreddit}" is not a subreddit name (r/name, name, or u/name for the owner's profile).`
		);
	const title = String(input.title ?? '')
		.replace(/\s+/g, ' ')
		.trim();
	if (!title) problems.push('title: required.');
	if (title.length > 300)
		problems.push(`title: at most 300 characters on Reddit (got ${title.length}).`);
	const body = String(input.body ?? '')
		.replace(/\r\n/g, '\n')
		.trim();
	if (body.length > 40000)
		problems.push(`body: at most 40,000 characters on Reddit (got ${body.length}).`);
	const media = (input.media ?? []).map((u) => String(u).trim());
	for (const u of media)
		if (!/^https:\/\//.test(u))
			problems.push(`media: "${u}" is not a public https URL (the browser downloads it).`);
	const isVideo = (u: string) => /\.(mp4|mov|m4v|webm)(\?|#|$)/i.test(u);
	const videos = media.filter(isVideo);
	const kind =
		input.kind ??
		(input.url ? 'link' : media.length ? (videos.length ? 'video' : 'image') : 'text');
	if (kind === 'link') {
		if (!input.url) problems.push('url: a link post needs one.');
		else if (!/^https?:\/\/[^\s]+\.[^\s]+$/.test(input.url.trim()))
			problems.push(`url: "${input.url}" is not a web link.`);
		if (media.length)
			problems.push('media: a link post carries the link, not uploads (use kind image or video).');
		if (body)
			problems.push(
				'body: link posts take no body here (put the text in a comment, or post as text with the link inside).'
			);
	}
	if (kind === 'text' && media.length)
		problems.push('media: give kind image or video to upload files.');
	if (kind === 'text' && input.url)
		problems.push(
			'url: a text post has no link field: put the link in the body, or use kind link.'
		);
	if (kind === 'image') {
		if (!media.length) problems.push('media: an image post needs 1 to 20 image URLs.');
		if (videos.length)
			problems.push('media: images and a video cannot be mixed; Reddit takes one video per post.');
		if (media.length > 20)
			problems.push(`media: a gallery holds at most 20 images (got ${media.length}).`);
	}
	if (kind === 'video') {
		if (media.length !== 1 || videos.length !== 1)
			problems.push('media: a video post takes exactly one video (.mp4, .mov or .webm URL).');
	}
	if (problems.length) throw new Error('Nothing was posted. ' + problems.join(' '));

	const blocked = async () => {
		if (/blocked by network security/i.test(await page.locator('body').innerText()))
			throw new Error(
				'Nothing was posted. Reddit blocked this browser ("network security"): try again later.'
			);
	};
	const wanted = (input.flair ?? '').trim();
	const pickFlair = (options: { id: string; text: string }[]) =>
		options.find((f) => f.id === wanted) ??
		options.find((f) => f.text.toLowerCase() === wanted.toLowerCase()) ??
		null;
	const listOf = (options: { id: string; text: string }[]) =>
		options.map((f) => `"${f.text}" (${f.id})`).join(', ');
	const postIdOf = (url: string) =>
		url.match(/\/comments\/([a-z0-9]+)/i)?.[1] ??
		url.match(/[?&]created=t3_([a-z0-9]+)/i)?.[1] ??
		null;

	// ── Text and link posts: old.reddit.com ────────────────────────────────────────────
	if (kind === 'text' || kind === 'link') {
		await page.goto(`${OLD}/r/${sub}/submit${kind === 'text' ? '?selftext=true' : ''}`);
		await blocked();
		const form = page.locator('form#newlink');
		if (!(await form.count())) {
			const first =
				(await page.locator('body').innerText()).split('\n').find((l) => l.trim()) ?? '';
			throw new Error(
				`Nothing was posted. Reddit shows no submit form for r/${sub} (not logged in, banned, private or restricted?): ${first.slice(0, 160)}`
			);
		}
		const tabs = (await form.locator('ul.tabmenu li').allInnerTexts()).map((t) =>
			t.trim().toLowerCase()
		);
		const field = form.locator(kind === 'text' ? '#text-field' : '#url-field');
		const allowed = tabs.length
			? tabs.includes(kind)
			: (await field.count()) > 0 && (await field.isVisible());
		if (!allowed)
			throw new Error(
				`Nothing was posted. r/${sub} does not accept ${kind} posts${tabs.length ? ` (it takes: ${tabs.join(', ')})` : ''}.`
			);
		if (tabs.length > 1)
			await form.locator('ul.tabmenu a').filter({ hasText: kind }).first().click();

		// Flair: the subreddit's list, before typing anything
		let flair: { id: string; text: string } | null = null;
		const select = form.getByRole('button', { name: 'select', exact: true });
		if (wanted) {
			if (!(await select.count()))
				throw new Error(`Nothing was posted. r/${sub} has no post flairs; remove flair.`);
			await select.first().click();
			const li = page.locator('.flairselector li[id]');
			try {
				await li.first().waitFor({ timeout: 8000 });
			} catch {}
			const options: { id: string; text: string }[] = [];
			for (let i = 0; i < Math.min(await li.count(), 100); i++)
				options.push({
					id: (await li.nth(i).getAttribute('id')) ?? '',
					text: (await li.nth(i).innerText()).trim()
				});
			flair = pickFlair(options);
			if (!flair) {
				await page.keyboard.press('Escape');
				throw new Error(
					`Nothing was posted. r/${sub} has no flair "${wanted}". Its flairs: ${listOf(options) || 'none listed to members'}.`
				);
			}
			await page.locator(`.flairselector li[id="${flair.id}"]`).click();
			const save = page.locator('.flairselector').getByRole('button', { name: 'save' });
			if (await save.count()) await save.first().click();
		}

		await form.locator('textarea[name="title"]').fill(title);
		if (kind === 'text' && body) await form.locator('textarea[name="text"]').fill(body);
		if (kind === 'link') await form.locator('input[name="url"]').fill(input.url!.trim());
		const replies = form.locator('input[name="sendreplies"]');
		if ((await replies.count()) && input.sendReplies === false) await replies.uncheck();

		const captcha = (await page.responses()).some((r) => r.url.includes('/api/requires_captcha/'));
		if (captcha) {
			try {
				const r = await page.waitForResponse('**/api/requires_captcha/**', { timeout: 1000 });
				if ((await r.json()) === true)
					throw new Error(
						'Nothing was posted. Reddit asks this account to solve a captcha to post: post by hand once (or ask the owner with browser_handoff).'
					);
			} catch (error) {
				if (error instanceof Error && error.message.startsWith('Nothing was posted')) throw error;
			}
		}
		if (input.dryRun) {
			return {
				status: 'dry_run',
				url: null,
				id: null,
				subreddit: `r/${sub}`,
				kind,
				title,
				flair: flair?.text ?? null,
				nsfw: !!input.nsfw,
				spoiler: !!input.spoiler,
				notes: ['The form is filled in; nothing was posted (dryRun).']
			};
		}

		await form.locator('button[name="submit"]').click();
		let url = '';
		for (let i = 0; i < 30; i++) {
			await page.waitForTimeout(1000);
			if (postIdOf(page.url())) {
				url = page.url();
				break;
			}
			const errors = (await page.locator('form#newlink .error').allInnerTexts())
				.map((t) => t.trim())
				.filter(Boolean);
			if (errors.length)
				throw new Error(`Reddit refused the post: ${[...new Set(errors)].join(' ')}`);
		}
		if (!url)
			throw new Error(
				'Reddit did not open the new post in time: check r/' + sub + ' before retrying.'
			);
		const id = postIdOf(url)!;

		// NSFW and spoiler: old reddit marks them on the post, right after it exists
		for (const [flag, label] of [
			[input.nsfw, 'nsfw'],
			[input.spoiler, 'spoiler']
		] as const) {
			if (!flag) continue;
			const button = page
				.locator('#siteTable .thing.link ul.flat-list.buttons a')
				.filter({ hasText: label });
			if (await button.count()) await button.first().click();
			else notes.push(`Could not mark the post ${label}: do it on Reddit.`);
		}
		return {
			status: 'posted',
			url: `${NEW}/r/${sub}/comments/${id}/`,
			id,
			subreddit: `r/${sub}`,
			kind,
			title,
			flair: flair?.text ?? null,
			nsfw: !!input.nsfw,
			spoiler: !!input.spoiler,
			notes
		};
	}

	// ── Image, gallery and video posts: the new composer ───────────────────────────────
	// It names flairs by text: a flair id (from reddit.subreddit-rules) is looked up first
	let flairName = wanted;
	if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(wanted)) {
		await page.goto(`${OLD}/r/${sub}/submit`);
		await blocked();
		const select = page
			.locator('form#newlink')
			.getByRole('button', { name: 'select', exact: true });
		if (await select.count()) {
			await select.first().click();
			const li = page.locator(`.flairselector li[id="${wanted}"]`);
			try {
				await li.waitFor({ timeout: 8000 });
				flairName = (await li.innerText()).trim();
			} catch {
				throw new Error(
					`Nothing was posted. r/${sub} has no flair with id ${wanted}: list them with reddit.subreddit-rules.`
				);
			}
		}
	}
	await page.goto(profile ? `${NEW}/user/${profile}/submit/` : `${NEW}/r/${sub}/submit/`);
	await blocked();
	const main = page.locator('main').first();
	const titleBox = main.getByRole('textbox', { name: 'Title' });
	try {
		await titleBox.waitFor({ timeout: 20000 });
	} catch {
		throw new Error(
			`Nothing was posted. The Reddit composer for r/${sub} did not load (not logged in, banned, private or restricted?).`
		);
	}
	// What the subreddit accepts: the 2026 composer names it in its media button ("Add images",
	// "Add video", "Add images or video"); the older one had a post-type toolbar
	let images = false;
	let video = false;
	for (const [name, i, v] of [
		['Add images or video', true, true],
		['Add images', true, false],
		['Add video', false, true]
	] as const) {
		if (await main.getByRole('button', { name, exact: true }).count()) {
			images ||= i;
			video ||= v;
		}
	}
	if (!images && !video) {
		const bar = main.getByRole('toolbar');
		images = (await bar.getByRole('button', { name: 'Image', exact: true }).count()) > 0;
		video = (await bar.getByRole('button', { name: 'Video', exact: true }).count()) > 0;
	}
	if (kind === 'video' ? !video : !images)
		throw new Error(
			`Nothing was posted. r/${sub} does not accept ${kind === 'video' ? 'video' : 'image'} posts${images || video ? ` (it takes ${images ? 'images' : 'videos'})` : ''}.`
		);

	// Flair, NSFW and spoiler live in one dialog
	let flairText: string | null = null;
	const tagsButton = main.getByRole('button', { name: 'Add flair and tags' });
	const tagsOnly = main.getByRole('button', { name: 'Add tags', exact: true });
	if (wanted || input.nsfw || input.spoiler || (await tagsButton.count())) {
		const opener = (await tagsButton.count()) ? tagsButton : tagsOnly;
		if (!(await opener.count())) {
			if (wanted) throw new Error(`Nothing was posted. r/${sub} has no post flairs; remove flair.`);
			throw new Error(
				`Nothing was posted. r/${sub} offers no NSFW or spoiler tags in its composer.`
			);
		}
		await opener.first().click();
		await page.waitForTimeout(1500);
		const all = main.getByRole('button', { name: 'View all flairs' });
		if (await all.count()) {
			await all.first().click();
			await page.waitForTimeout(800);
		}
		const radios = main.getByRole('radio');
		const options: { id: string; text: string }[] = [];
		let noFlair = false;
		for (let i = 0; i < Math.min(await radios.count(), 100); i++) {
			const text = (await radios.nth(i).innerText()).trim();
			if (text === 'No flair') noFlair = true;
			else if (text) options.push({ id: text, text });
		}
		if (wanted) {
			const found = options.find((f) => f.text.toLowerCase() === flairName.toLowerCase()) ?? null;
			if (!found) {
				await page.keyboard.press('Escape');
				throw new Error(
					`Nothing was posted. r/${sub} has no flair "${flairName}". Its flairs: ${options.map((f) => `"${f.text}"`).join(', ') || 'none'}.`
				);
			}
			await main.getByRole('radio', { name: found.text, exact: true }).first().click();
			flairText = found.text;
		} else if (options.length && !noFlair) {
			await page.keyboard.press('Escape');
			throw new Error(
				`Nothing was posted. r/${sub} requires a post flair. Its flairs: ${options.map((f) => `"${f.text}"`).join(', ')}.`
			);
		}
		for (const [flag, name] of [
			[input.nsfw, 'Not Safe For Work (NSFW)'],
			[input.spoiler, 'Spoiler']
		] as const) {
			if (!flag) continue;
			const sw = main.getByRole('switch', { name });
			if (!(await sw.count()))
				throw new Error(`Nothing was posted. r/${sub} does not offer the ${name} tag.`);
			if (!(await sw.first().isChecked())) await sw.first().click();
		}
		await main.getByRole('button', { name: 'Add', exact: true }).first().click();
	}

	await titleBox.fill(title);
	if (body) await main.getByRole('textbox', { name: 'Post body text field' }).fill(body);
	// The post's media field comes first in the page; later ones are for images in the body
	const input_ =
		kind === 'video'
			? main.locator('input[type="file"][accept*="video"]').first()
			: media.length > 1
				? main.locator('input[type="file"][multiple][accept*="image"]').first()
				: main.locator('input[type="file"][accept*="image"]').first();
	await input_.setInputFiles(media);
	const post = main.getByRole('button', { name: 'Post', exact: true });
	// A run has 120 s in all: uploads get most of it, the post's own page the rest
	let ready = false;
	for (let i = 0; i < 75 && !ready; i++) {
		ready = await post.isEnabled();
		if (!ready) await page.waitForTimeout(1000);
	}
	if (!ready)
		throw new Error(
			'Nothing was posted. Reddit keeps the Post button disabled (an upload failed, or a rule of the subreddit is not met).'
		);
	if (input.dryRun) {
		return {
			status: 'dry_run',
			url: null,
			id: null,
			subreddit: `r/${sub}`,
			kind,
			title,
			flair: flairText,
			nsfw: !!input.nsfw,
			spoiler: !!input.spoiler,
			notes: ['The composer is filled in; nothing was posted (dryRun).']
		};
	}
	await post.click();
	let url = '';
	for (let i = 0; i < 20; i++) {
		await page.waitForTimeout(1000);
		if (postIdOf(page.url())) {
			url = page.url();
			break;
		}
	}
	if (!url) {
		// Reddit sometimes stays on the composer (or a "removed by filters" notice) after creating
		// the post: find it among the owner's own submissions, by its title
		await page.goto(`${NEW}/user/me/submitted/`);
		const mine = page.locator('a[href*="/comments/"]').filter({ hasText: title }).first();
		try {
			await mine.waitFor({ timeout: 15000 });
			url = (await mine.getAttribute('href')) ?? '';
		} catch {}
		if (url)
			notes.push('Reddit did not open the post itself; it was found among your submissions.');
	}
	if (!postIdOf(url))
		throw new Error(
			`Post was clicked but Reddit showed no new post (a video may still be processing): check r/${sub} and your submissions before retrying.`
		);
	const id = postIdOf(url)!;
	return {
		status: 'posted',
		url: `${NEW}/r/${sub}/comments/${id}/`,
		id,
		subreddit: `r/${sub}`,
		kind,
		title,
		flair: flairText,
		nsfw: !!input.nsfw,
		spoiler: !!input.spoiler,
		notes
	};
}
