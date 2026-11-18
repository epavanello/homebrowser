/**
 * reddit.subreddit-rules: what a subreddit accepts, read from its own pages so an agent can
 * prepare a valid post for reddit.submit: allowed post types (text, link, image, video), its post
 * flairs (with ids) and whether one looks required, its posting guidelines and its rules.
 * Read only: it opens the submit pages but types and posts nothing.
 */
type Input = { subreddit: string; flairs?: boolean };

export default async function run(page: Page, input: Input) {
	const OLD = 'https://old.reddit.com';
	const NEW = 'https://www.reddit.com';
	const sub = String(input.subreddit ?? '')
		.trim()
		.replace(/^https?:\/\/[^/]*reddit\.com/i, '')
		.replace(/^\/?r\//i, '')
		.split(/[/?#]/)[0]!;
	if (!/^[A-Za-z0-9][A-Za-z0-9_]{1,20}$/.test(sub)) {
		throw new Error(`"${input.subreddit}" is not a subreddit name (r/name, name or its link).`);
	}
	const notes: string[] = [];
	const blocked = async () => {
		if (/blocked by network security/i.test(await page.locator('body').innerText()))
			throw new Error('Reddit blocked this browser ("network security"): try again later.');
	};
	const clean = (s: string) => s.replace(/\n{3,}/g, '\n\n').trim();

	// ── 1. Rules (old.reddit) ──────────────────────────────────────────────────────────
	await page.goto(`${OLD}/r/${sub}/about/rules`);
	await blocked();
	if (/\/(over18|quarantine)/.test(page.url()))
		throw new Error(
			`r/${sub} is NSFW or quarantined: open it once on Reddit to confirm, then try again.`
		);
	if (await page.locator('#noresults, .interstitial').count()) {
		const text = (await page.locator('body').innerText()).slice(0, 200);
		if (/private|banned|not found|there doesn't seem/i.test(text))
			throw new Error(`r/${sub} is private, banned or does not exist.`);
	}
	const items = page.locator('.subreddit-rule-item');
	const rules: { n: number; title: string; description: string; appliesTo: string | null }[] = [];
	const count = Math.min(await items.count(), 30);
	for (let i = 0; i < count; i++) {
		const item = items.nth(i);
		const part = async (cls: string) => {
			const loc = item.locator(cls);
			return (await loc.count()) ? clean(await loc.first().innerText()) : '';
		};
		rules.push({
			n: i + 1,
			title: await part('.subreddit-rule-title'),
			description: await part('.subreddit-rule-description'),
			appliesTo: (await part('.subreddit-rule-kind')) || null
		});
	}
	const titleLink = page.locator('.titlebox h1 a, .redditname a').first();
	const name = (await titleLink.count()) ? (await titleLink.innerText()).trim() : sub;
	const nsfw = (await page.locator('.side .titlebox .over18, body.over18').count()) > 0;

	// ── 2. Text and link posts, guidelines and flairs (old.reddit submit form) ──────────
	await page.goto(`${OLD}/r/${name}/submit`);
	await blocked();
	const form = page.locator('form#newlink');
	if (!(await form.count())) {
		const body = (await page.locator('body').innerText()).slice(0, 300);
		throw new Error(`Reddit shows no submit form for r/${name}: ${body.split('\n')[0]}`);
	}
	const tabs = (await form.locator('ul.tabmenu li').allInnerTexts()).map((t) =>
		t.trim().toLowerCase()
	);
	const urlField = form.locator('#url-field');
	const textField = form.locator('#text-field');
	const link =
		tabs.includes('link') ||
		(tabs.length === 0 && (await urlField.count()) > 0 && (await urlField.isVisible()));
	const text =
		tabs.includes('text') ||
		(tabs.length === 0 && (await textField.count()) > 0 && (await textField.isVisible()));
	const guidelinesEl = page.locator('.submit_text');
	const guidelines = (await guidelinesEl.count())
		? clean((await guidelinesEl.first().innerText()).replace(/^submitting to \/r\/\S+\s*/i, '')) ||
			null
		: null;

	const flairs: { id: string; text: string; editable: boolean }[] = [];
	let flairsEnabled = false;
	const select = form.getByRole('button', { name: 'select', exact: true });
	if (input.flairs !== false && (await select.count())) {
		flairsEnabled = true;
		await select.first().click();
		const li = page.locator('.flairselector li[id]');
		try {
			await li.first().waitFor({ timeout: 8000 });
		} catch {}
		const n = Math.min(await li.count(), 100);
		for (let i = 0; i < n; i++) {
			const item = li.nth(i);
			const id = (await item.getAttribute('id')) ?? '';
			const cls = (await item.getAttribute('class')) ?? '';
			const label = (await item.innerText()).trim();
			if (id && label && !flairs.some((f) => f.id === id))
				flairs.push({ id, text: label, editable: /texteditable/.test(cls) });
		}
		await page.keyboard.press('Escape');
	}

	// ── 3. Media and required flair (the new composer) ─────────────────────────────────
	await page.goto(`${NEW}/r/${name}/submit/`);
	await blocked();
	const main = page.locator('main').first();
	let image: boolean | null = null;
	let video: boolean | null = null;
	let flairRequired: boolean | null = null;
	try {
		await main.getByRole('textbox', { name: 'Title' }).waitFor({ timeout: 15000 });
		const toolbar = main.getByRole('toolbar');
		image = (await toolbar.getByRole('button', { name: 'Image', exact: true }).count()) > 0;
		video = (await toolbar.getByRole('button', { name: 'Video', exact: true }).count()) > 0;
		const tags = main.getByRole('button', { name: 'Add flair and tags' });
		if ((await tags.count()) && flairs.length) {
			await tags.first().click();
			await page.waitForTimeout(1500);
			const none = main.getByRole('radio', { name: 'No flair' });
			flairRequired = !(await none.count());
			await page.keyboard.press('Escape');
		} else if (!flairs.length) flairRequired = false;
	} catch {
		notes.push(
			'The new Reddit composer did not load: image/video support and the flair requirement are unknown.'
		);
	}
	if (flairRequired)
		notes.push('A post flair looks required here (the composer offers no "No flair").');
	if (flairsEnabled && !flairs.length)
		notes.push(
			'Flairs are on but not listed to members: Reddit may reject a post until a moderator flairs it.'
		);
	if (image)
		notes.push(
			'Several images make a gallery when the subreddit allows galleries (Reddit decides when posting).'
		);

	return {
		subreddit: `r/${name}`,
		url: `${NEW}/r/${name}/`,
		nsfw,
		postTypes: { text, link, image, video },
		flair: { enabled: flairsEnabled, required: flairRequired, options: flairs },
		limits: { titleMax: 300, bodyMax: 40000, galleryMax: 20 },
		guidelines,
		rules,
		notes
	};
}
