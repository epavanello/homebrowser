/**
 * tiktok.publish: posts one video on TikTok through TikTok Studio's web uploader
 * (tiktok.com/tiktokstudio/upload). ACTS: it publishes.
 *
 * TikTok's contract for posting (as DevPost enforces it for the Content Posting API) is checked
 * before the uploader opens: one video (MP4, MOV or WebM), caption up to 2,200 characters, a
 * visibility chosen explicitly (no default), comments/Duet/Stitch off unless allowed, commercial
 * content disclosed as "your brand", "branded content" or both, branded content never private,
 * and the owner's own agreement to TikTok's Music Usage Confirmation (and Branded Content Policy
 * for branded content): an agent passes them only when the owner said so.
 */
type Input = {
	video: string;
	caption?: string;
	visibility: 'everyone' | 'friends' | 'only_me';
	allowComments?: boolean;
	allowDuet?: boolean;
	allowStitch?: boolean;
	disclose?: boolean;
	yourBrand?: boolean;
	brandedContent?: boolean;
	aiGenerated?: boolean;
	musicUsageConsent: boolean;
	brandedContentConsent?: boolean;
	dryRun?: boolean;
};

export default async function run(page: Page, input: Input) {
	const problems: string[] = [];
	const caption = String(input.caption ?? '')
		.replace(/\r\n/g, '\n')
		.trim();
	if (!/^https:\/\//.test(String(input.video ?? '')))
		problems.push('video: a public https URL of the file (the browser downloads it).');
	else if (
		!/\.(mp4|mov|webm|m4v)(\?|#|$)/i.test(input.video) &&
		/\.(jpe?g|png|gif|webp)(\?|#|$)/i.test(input.video)
	)
		problems.push('video: TikTok takes one video here (MP4, MOV or WebM), not an image.');
	if (Array.from(caption).length > 2200)
		problems.push(`caption: at most 2,200 characters (got ${Array.from(caption).length}).`);
	if (!['everyone', 'friends', 'only_me'].includes(input.visibility))
		problems.push(
			'visibility: choose it explicitly: everyone, friends or only_me (TikTok requires no default).'
		);
	if (input.musicUsageConsent !== true)
		problems.push(
			"musicUsageConsent: TikTok requires the owner's agreement to its Music Usage Confirmation (https://www.tiktok.com/legal/page/global/music-usage-confirmation/en); pass true only if the owner agreed."
		);
	if (input.disclose && !input.yourBrand && !input.brandedContent)
		problems.push(
			'disclose: say whether the video promotes your brand (yourBrand), a third party (brandedContent), or both.'
		);
	if (!input.disclose && (input.yourBrand || input.brandedContent))
		problems.push(
			'yourBrand/brandedContent: set disclose: true too (commercial content disclosure).'
		);
	if (input.brandedContent && input.visibility === 'only_me')
		problems.push('visibility: branded content cannot be private (only_me).');
	if (input.brandedContent && input.brandedContentConsent !== true)
		problems.push(
			"brandedContentConsent: branded content needs the owner's agreement to TikTok's Branded Content Policy (https://www.tiktok.com/legal/page/global/bc-policy/en)."
		);
	if (problems.length) throw new Error('Nothing was posted. ' + problems.join(' '));

	const notes: string[] = [];
	await page.goto('https://www.tiktok.com/tiktokstudio/upload?from=upload');
	if (/\/login/.test(page.url()))
		throw new Error('Nothing was posted. The owner is not logged in to TikTok.');
	const file = page.locator('input[type="file"][accept*="video"]').first();
	try {
		await file.waitFor({ state: 'attached', timeout: 25000 });
	} catch {
		throw new Error('Nothing was posted. The TikTok Studio uploader did not load.');
	}
	await file.setInputFiles(input.video);

	// Caption: TikTok prefills the file name; replace it
	const editor = page.locator('.public-DraftEditor-content, [contenteditable="true"]').first();
	try {
		await editor.waitFor({ timeout: 120000 });
	} catch {
		throw new Error(
			'Nothing was posted. TikTok did not accept the video (format, duration or size).'
		);
	}
	await editor.click();
	await page.keyboard.press('ControlOrMeta+A');
	await page.keyboard.press('Backspace');
	if (caption) await editor.pressSequentially(caption);

	// Visibility: a dropdown in TikTok Studio
	const labels = { everyone: 'Everyone', friends: 'Friends', only_me: 'Only you' } as const;
	const who = page.getByText('Who can watch this video', { exact: false }).first();
	if (await who.count()) {
		const select = page
			.locator(
				'[data-e2e="video-visibility"], .who-can-watch select, [class*="visibility"] [role="combobox"], [class*="visibility"] button'
			)
			.first();
		if (await select.count()) {
			await select.click();
			const option = page.getByRole('option', { name: labels[input.visibility] }).first();
			if (await option.count()) await option.click();
			else await page.getByText(labels[input.visibility], { exact: true }).last().click();
		} else notes.push('Could not find the visibility menu: check it in TikTok Studio.');
	} else notes.push('TikTok showed no "Who can watch" setting.');

	// Interactions: off unless allowed
	const settings: [string, boolean][] = [
		['Comment', input.allowComments === true],
		['Duet', input.allowDuet === true],
		['Stitch', input.allowStitch === true]
	];
	const more = page.getByText('Show more', { exact: true });
	if (await more.count()) await more.first().click();
	for (const [name, on] of settings) {
		const box = page.getByRole('checkbox', { name, exact: true });
		if (await box.count()) await box.first().setChecked(on);
		else if (!on) notes.push(`TikTok showed no "${name}" setting: it keeps the account default.`);
	}
	const toggle = async (name: string, on: boolean) => {
		const sw = page.getByRole('switch', { name }).first();
		if (await sw.count()) await sw.setChecked(on);
		else if (on) throw new Error(`Nothing was posted. TikTok showed no "${name}" setting.`);
	};
	await toggle('Disclose post content', !!input.disclose);
	if (input.disclose) {
		if (input.yourBrand)
			await page.getByRole('checkbox', { name: 'Your brand' }).first().setChecked(true);
		if (input.brandedContent)
			await page.getByRole('checkbox', { name: 'Branded content' }).first().setChecked(true);
	}
	if (input.aiGenerated) await toggle('AI-generated content', true);

	const post = page.locator('button[data-e2e="post_video_button"]').first();
	const postAlt = page.getByRole('button', { name: 'Post', exact: true }).first();
	const button = (await post.count()) ? post : postAlt;
	let ready = false;
	for (let i = 0; i < 300 && !ready; i++) {
		ready = (await button.count()) > 0 && (await button.isEnabled());
		if (!ready) await page.waitForTimeout(1000);
	}
	if (!ready)
		throw new Error(
			'Nothing was posted. TikTok keeps the Post button disabled (the upload or checks did not finish).'
		);
	if (input.dryRun) {
		notes.unshift(
			'The video is uploaded and the form filled; nothing was posted (dryRun). TikTok may keep it as a draft.'
		);
		return { status: 'dry_run', url: null, id: null, caption, visibility: input.visibility, notes };
	}
	await button.click();
	let id: string | null = null;
	for (let i = 0; i < 90 && !id; i++) {
		try {
			const r = await page.waitForResponse(
				(r) =>
					/\/tiktok\/web\/project\/post|\/api\/v1\/web\/project\/post|\/post\/item/.test(r.url()),
				{ timeout: 1000 }
			);
			const data = await r.json();
			id =
				data?.single_post_resp_list?.[0]?.item_id ?? data?.item_id ?? data?.data?.item_id ?? null;
			if (!id && data?.status_code && data.status_code !== 0)
				throw new Error(`TikTok refused the video: ${data.status_msg ?? data.status_code}.`);
		} catch (error) {
			if (error instanceof Error && error.message.startsWith('TikTok refused')) throw error;
		}
		if (!id && /\/tiktokstudio\/content/.test(page.url())) break;
	}
	if (!id)
		notes.push(
			'TikTok did not return the video id: it may still be processing; see TikTok Studio > Posts.'
		);
	return {
		status: 'posted',
		url: id ? `https://www.tiktok.com/video/${id}` : null,
		id,
		caption,
		visibility: input.visibility,
		notes
	};
}
