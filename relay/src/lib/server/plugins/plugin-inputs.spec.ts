/**
 * Community plugins that act (post, upload) must refuse invalid input before touching the page:
 * each case runs the real script with a `page` that fails on first use, so a rule enforced too
 * late (or not at all) shows up as "the page was touched" instead of the expected message.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, test } from 'vitest';

const ROOT = join(import.meta.dirname, '..', '..', '..', '..', '..', 'plugins');
const TOUCHED = 'the page was touched';

type Run = (page: unknown, input: unknown) => Promise<unknown>;

function load(name: string): Run {
	const code = readFileSync(join(ROOT, name, 'script.ts'), 'utf8').replace(
		/^export default async function run\(/m,
		'async function run('
	);
	const js = ts.transpileModule(`${code}\nreturn run;`, {
		compilerOptions: { target: ts.ScriptTarget.ES2022 }
	}).outputText;
	return new Function(js)() as Run;
}

/** A page whose every use fails: proves validation happened first */
const untouchable: unknown = new Proxy(
	{},
	{
		get() {
			throw new Error(TOUCHED);
		}
	}
);

const refuses = (name: string, input: unknown, message: RegExp) =>
	expect(load(name)(untouchable, input)).rejects.toThrow(message);
const accepts = (name: string, input: unknown) =>
	expect(load(name)(untouchable, input)).rejects.toThrow(TOUCHED);

const image = 'https://cdn.example.com/a.jpg';
const video = 'https://cdn.example.com/a.mp4';

describe('x.post', () => {
	test('length is counted like X: URLs 23, emoji 2', async () => {
		await refuses('x.post', { posts: [{ text: 'a'.repeat(281) }] }, /281 characters.*limit is 280/);
		await refuses('x.post', { posts: [{ text: '🚀'.repeat(141) }] }, /282 characters/);
		await accepts('x.post', {
			posts: [{ text: `${'a'.repeat(250)} https://example.com/${'x'.repeat(100)}` }]
		});
		await accepts('x.post', { posts: [{ text: 'a'.repeat(3000) }], longPosts: true });
	});

	test('split turns a long text into a thread instead of refusing it', async () => {
		await accepts('x.post', { posts: [{ text: 'Sentence number one. '.repeat(40) }], split: true });
	});

	test('media and combinations X refuses', async () => {
		await refuses('x.post', { posts: [] }, /at least one post/);
		await refuses(
			'x.post',
			{ posts: [{ media: [{ url: video }, { url: image }] }] },
			/four images, or one video/
		);
		await refuses(
			'x.post',
			{ posts: [{ media: Array(5).fill({ url: image }) }] },
			/at most 4 images/
		);
		await refuses('x.post', { posts: [{ media: [{ url: 'http://a.example/x.jpg' }] }] }, /https/);
		await refuses(
			'x.post',
			{ posts: [{ text: 'hi' }], replyTo: '1', quote: '2' },
			/not a post link/
		);
		await refuses(
			'x.post',
			{ posts: [{ text: 'hi' }], replyTo: '1850000000000000010', quote: '1850000000000000011' },
			/choose one/
		);
		await refuses(
			'x.post',
			{ posts: [{ text: 'hi' }], replyTo: '1850000000000000010', replySettings: 'following' },
			/only a new post/
		);
		await refuses('x.post', { posts: [{ text: 'hi' }], community: 'my group' }, /community link/);
	});
});

describe('reddit.submit', () => {
	const base = { subreddit: 'r/test', title: 'A title' };
	test("Reddit's own limits and shapes", async () => {
		await refuses('reddit.submit', { ...base, title: 'x'.repeat(301) }, /at most 300/);
		await refuses('reddit.submit', { ...base, kind: 'link' }, /needs one/);
		await refuses('reddit.submit', { ...base, url: 'https://a.example', body: 'text' }, /no body/);
		await refuses('reddit.submit', { ...base, media: [image, video] }, /one video/);
		await refuses('reddit.submit', { ...base, media: Array(21).fill(image) }, /at most 20/);
		await refuses('reddit.submit', { ...base, subreddit: 'not a sub!' }, /not a subreddit/);
		await accepts('reddit.submit', { ...base, body: 'Hello' });
	});
});

describe('reddit.comment', () => {
	test('text and link are checked first', async () => {
		await refuses(
			'reddit.comment',
			{ url: 'https://www.reddit.com/r/a/comments/abc12/', text: ' ' },
			/required/
		);
		await refuses('reddit.comment', { url: 'https://example.com/x', text: 'hi' }, /not a Reddit/);
		await refuses('reddit.comment', { post: 'abc12', text: 'x'.repeat(10001) }, /10,000/);
		await accepts('reddit.comment', { post: 'abc12', text: 'Nice build!' });
	});
});

describe('instagram.publish', () => {
	test("Instagram's limits", async () => {
		await refuses('instagram.publish', { media: Array(11).fill(image) }, /at most 10/);
		await refuses(
			'instagram.publish',
			{ media: [image], caption: ' #a'.repeat(31) },
			/30 hashtags/
		);
		await refuses('instagram.publish', { media: ['https://a.example/x.gif'] }, /JPG, PNG/);
		await refuses(
			'instagram.publish',
			{ media: [video], altTexts: ['a dog'] },
			/images, not videos/
		);
		await refuses(
			'instagram.publish',
			{ media: [image, image], shareToFeed: false },
			/only a reel/
		);
		await accepts('instagram.publish', { media: [image, video], caption: 'Hello' });
	});
});

describe('tiktok.publish', () => {
	const base = { video, visibility: 'everyone', musicUsageConsent: true };
	test("TikTok's posting contract", async () => {
		await refuses('tiktok.publish', { ...base, musicUsageConsent: false }, /Music Usage/);
		await refuses('tiktok.publish', { ...base, visibility: undefined }, /explicitly/);
		await refuses('tiktok.publish', { ...base, disclose: true }, /your brand/);
		await refuses(
			'tiktok.publish',
			{
				...base,
				disclose: true,
				brandedContent: true,
				brandedContentConsent: true,
				visibility: 'only_me'
			},
			/cannot be private/
		);
		await refuses(
			'tiktok.publish',
			{ ...base, disclose: true, brandedContent: true },
			/Branded Content Policy/
		);
		await accepts('tiktok.publish', base);
	});
});

describe('youtube.upload', () => {
	const base = { video, title: 'My video', visibility: 'unlisted', madeForKids: false };
	test("YouTube's rules", async () => {
		await refuses('youtube.upload', { ...base, title: 'a <b>' }, /refuses "<"/);
		await refuses('youtube.upload', { ...base, title: 'x'.repeat(101) }, /at most 100/);
		await refuses('youtube.upload', { ...base, madeForKids: undefined }, /madeForKids/);
		await refuses('youtube.upload', { ...base, tags: ['x'.repeat(300), 'y'.repeat(300)] }, /500/);
		await refuses('youtube.upload', { ...base, video: image }, /looks like an image/);
		await accepts('youtube.upload', base);
	});
});

describe('x.react, x.follow, x.delete', () => {
	test('refuse what is not a post, a handle or an allowed action', async () => {
		await refuses('x.react', { url: 'https://x.com/someone', action: 'like' }, /not an X post/);
		await refuses('x.react', { url: '1850000000000000010', action: 'quote' }, /action must be/);
		await accepts('x.react', { url: 'https://x.com/a/status/1850000000000000010', action: 'like' });
		await refuses('x.follow', { handle: 'not a handle!', action: 'follow' }, /not an X handle/);
		await refuses('x.follow', { handle: '@someone', action: 'block' }, /follow or unfollow/);
		await accepts('x.follow', { handle: 'https://x.com/someone', action: 'unfollow' });
		await refuses('x.delete', { url: 'https://x.com/someone' }, /not an X post/);
		await accepts('x.delete', { url: '1850000000000000010', dryRun: true });
		await refuses('x.delete', {}, /one of them/);
		await refuses(
			'x.delete',
			{ url: '1850000000000000010', scheduled: '1850000000000000011' },
			/one of them/
		);
		await refuses('x.delete', { scheduled: 'tomorrow' }, /not a scheduled post id/);
		await accepts('x.delete', { scheduled: '1850000000000000011' });
	});
});

describe('x.post schedule', () => {
	test('a date and time, in the future, within about 18 months', async () => {
		const post = { posts: [{ text: 'hi' }] };
		await refuses('x.post', { ...post, schedule: 'tomorrow 9am' }, /not a date and time/);
		await refuses('x.post', { ...post, schedule: '2026-13-01T09:00Z' }, /not a valid date/);
		await refuses('x.post', { ...post, schedule: '2020-01-01T09:00Z' }, /at least 5 minutes/);
		await refuses('x.post', { ...post, schedule: '2099-01-01T09:00+01:00' }, /18 months/);
		const soon = new Date(Date.now() + 86400e3).toISOString().slice(0, 16);
		await accepts('x.post', { ...post, schedule: soon });
		await accepts('x.post', { ...post, schedule: `${soon}+01:00` });
	});
});
