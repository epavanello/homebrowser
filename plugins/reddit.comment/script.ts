/**
 * reddit.comment: comments on a Reddit post, or replies to a comment, with the owner's account,
 * through old.reddit.com's comment forms (the text is Markdown). ACTS: it posts a comment.
 * Checked first: the text (1 to 10,000 characters, Reddit's limit), the link, and that the
 * thread takes comments (not locked or archived). `dryRun` fills the form and stops.
 */
type Input = { url?: string; post?: string; comment?: string; text: string; dryRun?: boolean };

export default async function run(page: Page, input: Input) {
	const OLD = 'https://old.reddit.com';
	const BASE = 'https://www.reddit.com';
	const text = String(input.text ?? '')
		.replace(/\r\n/g, '\n')
		.trim();
	const problems: string[] = [];
	if (!text) problems.push('text: required.');
	if (text.length > 10000)
		problems.push(`text: at most 10,000 characters on Reddit (got ${text.length}).`);

	let postId = String(input.post ?? '')
		.trim()
		.replace(/^t3_/, '');
	let commentId = String(input.comment ?? '')
		.trim()
		.replace(/^t1_/, '');
	const link = String(input.url ?? '').trim();
	if (link && !/\/s\/[A-Za-z0-9]+/.test(link)) {
		const m =
			link.match(/comments\/([a-z0-9]+)(?:\/[^/?#]*\/([a-z0-9]+))?/i) ??
			link.match(/redd\.it\/([a-z0-9]+)/i);
		if (!m) problems.push(`url: "${link}" is not a Reddit post or comment link.`);
		else {
			postId = postId || m[1]!;
			commentId = commentId || m[2] || '';
		}
	}
	if (!postId && !/\/s\/[A-Za-z0-9]+/.test(link))
		problems.push('Give url (a post or comment link) or post (a post id).');
	if (postId && !/^[a-z0-9]{3,12}$/i.test(postId))
		problems.push(`post: "${postId}" is not a post id.`);
	if (commentId && !/^[a-z0-9]{3,12}$/i.test(commentId))
		problems.push(`comment: "${commentId}" is not a comment id.`);
	if (problems.length) throw new Error('Nothing was posted. ' + problems.join(' '));

	if (!postId) {
		// A share link (/s/…) redirects to the post or comment
		await page.goto(link);
		const m = page.url().match(/comments\/([a-z0-9]+)(?:\/[^/?#]*\/([a-z0-9]+))?/i);
		if (!m) throw new Error(`Nothing was posted. ${link} did not lead to a Reddit post.`);
		postId = m[1]!;
		commentId = commentId || m[2] || '';
	}

	await page.goto(`${OLD}/comments/${postId}/${commentId ? `_/${commentId}/` : ''}?context=0`);
	if (/blocked by network security/i.test(await page.locator('body').innerText()))
		throw new Error(
			'Nothing was posted. Reddit blocked this browser ("network security"): try again later.'
		);
	if (!(await page.locator('#siteTable > div.thing.link').count()))
		throw new Error(
			`Nothing was posted. Post ${postId} was not found (deleted, private, or the owner is not logged in).`
		);
	const meEl = page.locator('#header span.user a').first();
	const me = (await meEl.count()) ? (await meEl.innerText()).trim() : '';
	if (!me || /login|sign up/i.test(me))
		throw new Error('Nothing was posted. The owner is not logged in to Reddit.');
	const thing = page.locator('#siteTable > div.thing.link').first();
	const cls = (await thing.getAttribute('class')) ?? '';
	if (/\blocked\b/.test(cls))
		throw new Error('Nothing was posted. This thread is locked: it takes no new comments.');
	if (
		/\barchived\b/.test(cls) ||
		(await page.locator('.commentarea .archived-infobar, .archived-infobar').count())
	)
		throw new Error('Nothing was posted. This thread is archived: it takes no new comments.');

	let form: Locator;
	let list: Locator;
	if (commentId) {
		const parent = page.locator(`.thing.comment[data-fullname="t1_${commentId}"]`).first();
		if (!(await parent.count()))
			throw new Error(`Nothing was posted. Comment ${commentId} was not found in post ${postId}.`);
		const reply = parent.locator(':scope > .entry ul.flat-list a').filter({ hasText: 'reply' });
		if (!(await reply.count()))
			throw new Error(
				'Nothing was posted. This comment takes no replies (locked, deleted or archived).'
			);
		await reply.first().click();
		form = parent.locator(':scope > .child form.usertext').first();
		list = parent.locator(`:scope > .child > .sitetable > .thing.comment[data-author="${me}"]`);
	} else {
		form = page.locator('.commentarea > form.usertext').first();
		list = page.locator(`.commentarea > .sitetable > .thing.comment[data-author="${me}"]`);
		if (!(await form.count()))
			throw new Error(
				'Nothing was posted. Reddit shows no comment box on this post (locked, archived or restricted).'
			);
	}
	const box = form.locator('textarea[name="text"]');
	await box.waitFor({ timeout: 10000 });
	await box.fill(text);
	if (input.dryRun) {
		return {
			status: 'dry_run',
			url: null,
			id: null,
			post: postId,
			parent: commentId ? `t1_${commentId}` : `t3_${postId}`,
			author: `u/${me}`,
			text,
			notes: ['The comment is typed; nothing was posted (dryRun).']
		};
	}
	const ids = async () => {
		const out: string[] = [];
		for (let i = 0; i < Math.min(await list.count(), 50); i++)
			out.push((await list.nth(i).getAttribute('data-fullname')) ?? '');
		return out;
	};
	const had = await ids();
	await form.locator('.usertext-buttons button[type="submit"]').first().click();
	let full: string | null = null;
	let index = -1;
	for (let i = 0; i < 30 && !full; i++) {
		await page.waitForTimeout(1000);
		const errors = (await form.locator('.error').allInnerTexts())
			.map((t) => t.trim())
			.filter(Boolean);
		if (errors.length)
			throw new Error(`Reddit refused the comment: ${[...new Set(errors)].join(' ')}`);
		const now = await ids();
		index = now.findIndex((id) => id && !had.includes(id));
		if (index >= 0) full = now[index]!;
	}
	if (!full)
		throw new Error(
			'Reddit did not show the new comment in time: check the thread before retrying.'
		);
	const mine = list.nth(index);
	const permalink = await mine.getAttribute('data-permalink');
	return {
		status: 'posted',
		url: permalink ? BASE + permalink : `${BASE}/comments/${postId}/_/${full.replace(/^t1_/, '')}/`,
		id: full.replace(/^t1_/, ''),
		post: postId,
		parent: commentId ? `t1_${commentId}` : `t3_${postId}`,
		author: `u/${me}`,
		text,
		notes: [] as string[]
	};
}
