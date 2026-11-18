/**
 * instagram.publish: publishes an Instagram post (one image, or a carousel of 2-10 images and
 * videos) or a reel (one video) through instagram.com's "Create" dialog. ACTS: it publishes.
 *
 * Instagram's rules are checked before the dialog opens (as DevPost enforces them through the
 * API): 1 to 10 media, caption up to 2,200 characters, at most 30 hashtags and 20 @mentions,
 * images as JPG/PNG/WebP/HEIC and videos as MP4/MOV, alt text only for images.
 */
type Input = {
	media: string[];
	caption?: string;
	crop?: 'original' | 'square' | 'portrait' | 'landscape';
	altTexts?: string[];
	location?: string;
	hideLikes?: boolean;
	disableComments?: boolean;
	shareToFeed?: boolean;
	dryRun?: boolean;
};

export default async function run(page: Page, input: Input) {
	const BASE = 'https://www.instagram.com';
	const problems: string[] = [];
	const media = (input.media ?? []).map((u) => String(u).trim());
	const caption = String(input.caption ?? '')
		.replace(/\r\n/g, '\n')
		.trim();
	const isVideo = (u: string) => /\.(mp4|mov|m4v)(\?|#|$)/i.test(u);
	if (!media.length) problems.push('media: Instagram needs at least one image or video.');
	if (media.length > 10)
		problems.push(`media: a carousel holds at most 10 items (got ${media.length}).`);
	for (const u of media) {
		if (!/^https:\/\//.test(u))
			problems.push(`media: "${u}" is not a public https URL (the browser downloads it).`);
		else if (/\.(gif|svg|bmp|tiff?|webm|avi|mkv)(\?|#|$)/i.test(u))
			problems.push(
				`media: "${u}": Instagram takes JPG, PNG, WebP or HEIC images and MP4 or MOV videos.`
			);
	}
	if (Array.from(caption).length > 2200)
		problems.push(`caption: at most 2,200 characters (got ${Array.from(caption).length}).`);
	const hashtags = caption.match(/(^|\s)#[\p{L}\p{N}_]+/gu)?.length ?? 0;
	if (hashtags > 30) problems.push(`caption: at most 30 hashtags (got ${hashtags}).`);
	const mentions = caption.match(/(^|\s)@[A-Za-z0-9._]+/g)?.length ?? 0;
	if (mentions > 20) problems.push(`caption: at most 20 @mentions (got ${mentions}).`);
	const alts = input.altTexts ?? [];
	if (alts.length > media.length) problems.push('altTexts: one per media item at most.');
	alts.forEach((a, i) => {
		if (a && media[i] && isVideo(media[i]!))
			problems.push(`altTexts[${i}]: alt text is for images, not videos.`);
		if (a && a.length > 100) problems.push(`altTexts[${i}]: at most 100 characters.`);
	});
	const reel = media.length === 1 && isVideo(media[0]!);
	if (input.shareToFeed === false && !reel)
		problems.push('shareToFeed: only a reel (one video) can stay off the feed.');
	if (problems.length) throw new Error('Nothing was published. ' + problems.join(' '));

	await page.goto(`${BASE}/`);
	if (
		/\/accounts\/login/.test(page.url()) ||
		(await page.locator('input[name="username"]').count())
	)
		throw new Error('Nothing was published. The owner is not logged in to Instagram.');
	const create = page.locator('svg[aria-label="New post"]').first();
	try {
		await create.waitFor({ timeout: 20000 });
	} catch {
		throw new Error(
			'Nothing was published. Instagram did not show its "New post" button (a cookie or login screen?).'
		);
	}
	await create.click();
	const postItem = page.getByRole('link', { name: 'Post', exact: true });
	if (await postItem.count()) await postItem.first().click();
	const fileInput = page.locator('[role="dialog"] input[type="file"]').first();
	try {
		await fileInput.waitFor({ state: 'attached', timeout: 15000 });
	} catch {
		throw new Error('Nothing was published. The "Create new post" dialog did not open.');
	}
	await fileInput.setInputFiles(media);

	const button = (name: string) =>
		page.locator('[role="dialog"]').getByRole('button', { name, exact: true });
	const waitButton = async (name: string, ms: number) => {
		const b = button(name);
		try {
			await b.first().waitFor({ timeout: ms });
			return b.first();
		} catch {
			const text = (await page.locator('[role="dialog"]').last().innerText()).slice(0, 200);
			throw new Error(
				`Nothing was published. Instagram did not reach "${name}": ${text.split('\n').slice(0, 3).join(' ')}`
			);
		}
	};
	if (reel) {
		const ok = page.locator('[role="dialog"]').getByRole('button', { name: 'OK', exact: true });
		try {
			await ok.first().waitFor({ timeout: 5000 });
			await ok.first().click();
		} catch {}
	}

	// Crop, then filters
	await waitButton('Next', 120000);
	if (input.crop) {
		const crop = page.locator(
			'[role="dialog"] svg[aria-label="Select crop"], [role="dialog"] svg[aria-label="Select Crop"]'
		);
		if (await crop.count()) {
			await crop.first().click();
			const label = { original: 'Original', square: '1:1', portrait: '4:5', landscape: '16:9' }[
				input.crop
			];
			await page.locator('[role="dialog"]').getByText(label, { exact: true }).first().click();
		}
	}
	await (await waitButton('Next', 10000)).click();
	await page.waitForTimeout(1500);
	await (await waitButton('Next', 30000)).click();

	// Caption and settings
	const captionBox = page.locator('[role="dialog"] [aria-label="Write a caption..."]').first();
	await captionBox.waitFor({ timeout: 15000 });
	if (caption) await captionBox.fill(caption);
	const notes: string[] = [];
	if (input.location) {
		const loc = page
			.locator(
				'[role="dialog"] input[placeholder="Add location"], [role="dialog"] input[name="creation-location-input"]'
			)
			.first();
		if (await loc.count()) {
			await loc.fill(input.location);
			const first = page
				.locator('[role="dialog"] [role="button"], [role="dialog"] button')
				.filter({ hasText: input.location })
				.first();
			try {
				await first.waitFor({ timeout: 8000 });
				await first.click();
			} catch {
				notes.push(`Location "${input.location}" was not found: posted without it.`);
				await loc.fill('');
			}
		}
	}
	if (alts.some(Boolean) || input.hideLikes || input.disableComments) {
		const access = page.locator('[role="dialog"]').getByText('Accessibility', { exact: true });
		if (alts.some(Boolean) && (await access.count())) {
			await access.first().click();
			const fields = page.locator('[role="dialog"] input[placeholder="Write alt text..."]');
			for (let i = 0; i < Math.min(alts.length, await fields.count()); i++)
				if (alts[i]) await fields.nth(i).fill(alts[i]!);
		}
		const advanced = page
			.locator('[role="dialog"]')
			.getByText('Advanced settings', { exact: true });
		if ((input.hideLikes || input.disableComments) && (await advanced.count())) {
			await advanced.first().click();
			const toggles: [boolean | undefined, string][] = [
				[input.hideLikes, 'Hide like and view counts on this post'],
				[input.disableComments, 'Turn off commenting']
			];
			for (const [flag, name] of toggles) {
				if (!flag) continue;
				const sw = page.locator('[role="dialog"]').getByRole('switch', { name });
				if (await sw.count()) await sw.first().setChecked(true);
				else notes.push(`"${name}" was not offered: set it on Instagram.`);
			}
		}
	}
	if (reel && input.shareToFeed === false) {
		const sw = page.locator('[role="dialog"]').getByRole('switch', { name: 'Also share to feed' });
		if (await sw.count()) await sw.first().setChecked(false);
		else notes.push('"Share to feed" was not offered: the reel also appears in the feed.');
	}
	if (input.dryRun) {
		notes.unshift('Everything is filled in; nothing was published (dryRun).');
		return {
			status: 'dry_run',
			url: null,
			code: null,
			kind: reel ? 'reel' : media.length > 1 ? 'carousel' : 'post',
			media: media.length,
			caption,
			notes
		};
	}

	await (await waitButton('Share', 10000)).click();
	let code: string | null = null;
	for (let i = 0; i < 180 && !code; i++) {
		try {
			const r = await page.waitForResponse(
				(r) => /\/api\/v1\/media\/configure|configure_sidecar|configure_to_clips/.test(r.url()),
				{ timeout: 1000 }
			);
			const data = await r.json();
			code = data?.media?.code ?? null;
			if (!code && data?.status === 'fail')
				throw new Error(`Instagram refused the post: ${data?.message ?? 'no reason given'}.`);
		} catch (error) {
			if (error instanceof Error && error.message.startsWith('Instagram refused')) throw error;
		}
		if (!code && (await page.getByText('has been shared').count())) break;
	}
	const kind = reel ? 'reel' : media.length > 1 ? 'carousel' : 'post';
	if (!code) notes.push("Instagram did not return the new post's link: find it on the profile.");
	return {
		status: 'published',
		url: code ? `${BASE}/${reel ? 'reel' : 'p'}/${code}/` : null,
		code,
		kind,
		media: media.length,
		caption,
		notes
	};
}
