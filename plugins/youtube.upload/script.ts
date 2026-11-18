/**
 * youtube.upload: uploads a video to the owner's YouTube channel through YouTube Studio, with its
 * title, description, audience (made for kids, required by YouTube), visibility and optional tags
 * and thumbnail. ACTS: it publishes (or saves as private/unlisted).
 *
 * YouTube's rules are checked before Studio is opened: title 1-100 characters, description up to
 * 5,000, no "<" or ">" in either, tags up to 500 characters in all, one video file (.mp4, .mov,
 * .webm…). The run waits for the upload to finish before saving: the run's tab closes at the end,
 * which would stop an upload still in progress (raise SCRIPT_TIMEOUT_SECONDS for big files).
 */
type Input = {
	video: string;
	title: string;
	description?: string;
	visibility: 'private' | 'unlisted' | 'public';
	madeForKids: boolean;
	tags?: string[];
	thumbnail?: string;
	alteredContent?: boolean;
	dryRun?: boolean;
};

export default async function run(page: Page, input: Input) {
	const problems: string[] = [];
	const title = String(input.title ?? '')
		.replace(/\s+/g, ' ')
		.trim();
	const description = String(input.description ?? '')
		.replace(/\r\n/g, '\n')
		.trim();
	const tags = (input.tags ?? []).map((t) => String(t).trim()).filter(Boolean);
	if (!title) problems.push('title: required.');
	if (Array.from(title).length > 100)
		problems.push(`title: at most 100 characters on YouTube (got ${Array.from(title).length}).`);
	if (/[<>]/.test(title)) problems.push('title: YouTube refuses "<" and ">".');
	if (description.length > 5000)
		problems.push(`description: at most 5,000 characters (got ${description.length}).`);
	if (/[<>]/.test(description)) problems.push('description: YouTube refuses "<" and ">".');
	if (tags.join(',').length > 500)
		problems.push(`tags: at most 500 characters in all (got ${tags.join(',').length}).`);
	if (!/^https:\/\//.test(String(input.video ?? '')))
		problems.push('video: a public https URL of the file (the browser downloads it).');
	else if (/\.(jpe?g|png|gif|webp)(\?|#|$)/i.test(input.video))
		problems.push('video: this looks like an image; YouTube takes one video.');
	if (input.thumbnail && !/^https:\/\//.test(input.thumbnail))
		problems.push('thumbnail: a public https URL of a JPG or PNG.');
	if (!['private', 'unlisted', 'public'].includes(input.visibility))
		problems.push('visibility: private, unlisted or public.');
	if (typeof input.madeForKids !== 'boolean')
		problems.push(
			'madeForKids: YouTube requires this declaration (true or false) for every upload.'
		);
	if (problems.length) throw new Error('Nothing was uploaded. ' + problems.join(' '));

	const notes: string[] = [];
	await page.goto('https://studio.youtube.com/');
	if (/accounts\.google\.com/.test(page.url()))
		throw new Error('Nothing was uploaded. The owner is not logged in to YouTube.');
	const uploadIcon = page.locator('#upload-icon').first();
	try {
		await uploadIcon.waitFor({ timeout: 25000 });
	} catch {
		const body = (await page.locator('body').innerText()).slice(0, 200);
		throw new Error(
			`Nothing was uploaded. YouTube Studio did not load (no channel yet?): ${body.split('\n')[0]}`
		);
	}
	await uploadIcon.click();
	const dialog = page.locator('ytcp-uploads-dialog');
	await dialog.locator('input[type="file"][name="Filedata"]').setInputFiles(input.video);

	// Details
	const titleBox = dialog.locator('#title-textarea #textbox');
	try {
		await titleBox.waitFor({ timeout: 60000 });
	} catch {
		const error = dialog.locator('.error-area, #error-message');
		const why = (await error.count()) ? (await error.first().innerText()).trim() : '';
		throw new Error(
			`Nothing was published. YouTube did not open the video details${why ? `: ${why}` : ' (daily upload limit, or the file was refused)'}.`
		);
	}
	await titleBox.fill(title);
	if (description) await dialog.locator('#description-textarea #textbox').fill(description);
	if (input.thumbnail) {
		const thumb = dialog.locator(
			'ytcp-thumbnails-compact-editor-uploader input[type="file"], input#file-loader'
		);
		if (await thumb.count()) await thumb.first().setInputFiles(input.thumbnail);
		else notes.push('No custom thumbnail: YouTube offers it only to verified channels.');
	}
	const kids = dialog.locator(
		`tp-yt-paper-radio-button[name="${input.madeForKids ? 'VIDEO_MADE_FOR_KIDS_MFK' : 'VIDEO_MADE_FOR_KIDS_NOT_MFK'}"]`
	);
	await kids.first().click();
	if (tags.length || input.alteredContent !== undefined) {
		const more = dialog.locator('#toggle-button');
		if (await more.count()) await more.first().click();
	}
	const altered = dialog.locator(
		`tp-yt-paper-radio-button[name="${input.alteredContent ? 'VIDEO_HAS_ALTERED_CONTENT_YES' : 'VIDEO_HAS_ALTERED_CONTENT_NO'}"]`
	);
	if (await altered.count()) await altered.first().click();
	else if (input.alteredContent)
		notes.push('YouTube showed no "altered content" question: set it in Studio if needed.');
	if (tags.length) {
		const tagBox = dialog.locator(
			'ytcp-form-input-container#tags-container input, #tags-container input#text-input'
		);
		if (await tagBox.count()) await tagBox.first().fill(tags.join(',') + ',');
		else notes.push('YouTube showed no tags field: tags were not set.');
	}

	// Video elements, Checks, Visibility
	const next = dialog.locator('#next-button');
	for (let step = 0; step < 3; step++) {
		await next.click();
		await page.waitForTimeout(1200);
	}
	const visibility = dialog.locator(
		`tp-yt-paper-radio-button[name="${input.visibility.toUpperCase()}"]`
	);
	try {
		await visibility.first().waitFor({ timeout: 15000 });
	} catch {
		throw new Error(
			'Nothing was published. Studio did not reach the Visibility step (a required field may be missing).'
		);
	}
	await visibility.first().click();
	const link = dialog.locator('ytcp-video-info a, .video-url-fadeable a').first();
	const href = (await link.count()) ? await link.getAttribute('href') : null;
	const id = href?.match(/(?:youtu\.be\/|v=|shorts\/)([\w-]{6,})/)?.[1] ?? null;

	// Wait for the upload itself: closing the tab earlier would stop it
	const progress = dialog.locator('ytcp-video-upload-progress');
	for (let i = 0; i < 1800; i++) {
		const text = (await progress.count()) ? (await progress.first().innerText()).trim() : '';
		if (/limit|error|failed|rejected/i.test(text) && !/no issues/i.test(text))
			throw new Error(`YouTube reports a problem with the upload: ${text}`);
		if (!/uploading|upload(ed)? \d+%|\d+% uploaded|waiting/i.test(text)) break;
		await page.waitForTimeout(2000);
	}
	if (input.dryRun) {
		notes.push(
			'The video is uploaded as a draft in Studio and the form is filled; nothing was published (dryRun). Delete the draft in Studio if unwanted.'
		);
		return {
			status: 'dry_run',
			id,
			url: id ? `https://youtu.be/${id}` : null,
			studioUrl: id ? `https://studio.youtube.com/video/${id}/edit` : null,
			title,
			visibility: input.visibility,
			madeForKids: input.madeForKids,
			thumbnail: id ? `https://i.ytimg.com/vi/${id}/mqdefault.jpg` : null,
			notes
		};
	}
	await dialog.locator('#done-button').click();
	await page.waitForTimeout(3000);
	const shared = page.locator('ytcp-video-share-dialog, ytcp-prechecks-warning-dialog').first();
	if ((await shared.count()) && /prechecks|copyright/i.test(await shared.innerText()))
		notes.push('YouTube flagged something during checks: see the video in Studio.');
	return {
		status: input.visibility === 'public' ? 'published' : 'saved',
		id,
		url: id ? `https://youtu.be/${id}` : null,
		studioUrl: id ? `https://studio.youtube.com/video/${id}/edit` : null,
		title,
		visibility: input.visibility,
		madeForKids: input.madeForKids,
		thumbnail: id ? `https://i.ytimg.com/vi/${id}/mqdefault.jpg` : null,
		notes
	};
}
