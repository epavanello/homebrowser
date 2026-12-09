import { mkdtempSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { describe, expect, test, vi } from 'vitest';

const dir = mkdtempSync(join(tmpdir(), 'staged-spec-'));

vi.mock('$app/env/private', () => ({
	BETTER_AUTH_SECRET: 'test-secret-0123456789abcdef0123456789',
	ORIGIN: 'https://relay.example',
	DATABASE_URL: `file:${dir}/relay.db`
}));

const staged = await import('./staged.ts');
const { sniff, stageBytes, stageSlot, receive, openStaged, sweep, checkFetchUrl, stagedRoot } =
	staged;

const mp4 = () => {
	const bytes = Buffer.alloc(64);
	bytes.writeUInt32BE(32, 0);
	bytes.write('ftypisom', 4, 'latin1');
	return bytes;
};
const png = () => Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(56)]);

const parts = (link: string) => {
	const url = new URL(link);
	return {
		name: url.pathname.slice('/staged/'.length),
		e: url.searchParams.get('e')!,
		s: url.searchParams.get('s')!
	};
};

describe('staged files', () => {
	test('the type comes from the bytes, among the uploadable ones', () => {
		expect(sniff(mp4())).toBe('video/mp4');
		expect(sniff(png())).toBe('image/png');
		const mov = mp4();
		mov.write('qt  ', 8, 'latin1');
		expect(sniff(mov)).toBe('video/quicktime');
		expect(sniff(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeNull();
		expect(sniff(Buffer.from('<!doctype html><html><body>hi</body></html>'))).toBeNull();
		const audio = mp4();
		audio.write('M4A ', 8, 'latin1');
		expect(sniff(audio)).toBeNull();
	});

	test('files live next to a file database', () => {
		expect(stagedRoot()).toBe(join(dir, 'staged'));
		expect(stagedRoot('libsql://db.example')).toContain('homebrowser-staged');
	});

	test('inline bytes give a signed link with the right extension', async () => {
		const file = await stageBytes('u1', mp4());
		expect(file.contentType).toBe('video/mp4');
		const { name, e, s } = parts(file.url);
		expect(name.endsWith('.mp4')).toBe(true);
		const opened = await openStaged(name, e, s);
		expect(opened?.contentType).toBe('video/mp4');
		expect((await readFile(opened!.path)).equals(mp4())).toBe(true);
		// A changed extension, expiry or signature opens nothing
		expect(await openStaged(name.replace('.mp4', '.png'), e, s)).toBeNull();
		expect(await openStaged(name, String(Number(e) + 1), s)).toBeNull();
		expect(await openStaged(name, e, `${s.slice(0, -2)}xx`)).toBeNull();
	});

	test('something else than an image or video is refused and not kept', async () => {
		await expect(
			stageBytes('u1', Buffer.from('#!/bin/sh\necho hacked\n'.repeat(4)))
		).rejects.toThrow(/Not an image or video/);
	});

	test('a PUT link works once, and its file is then served', async () => {
		const slot = await stageSlot('u2');
		const { name, e, s } = parts(slot.put);
		const file = await receive(name, e, s, Readable.from([png()]));
		expect(file.contentType).toBe('image/png');
		await expect(receive(name, e, s, Readable.from([png()]))).rejects.toThrow(/already used/);
		const got = parts(file.url);
		expect(await openStaged(got.name, got.e, got.s)).not.toBeNull();
		// The PUT signature does not open the file, and the GET one does not upload
		expect(await openStaged(got.name, e, s)).toBeNull();
		await expect(receive(name, got.e, got.s, Readable.from([png()]))).rejects.toThrow(/not valid/);
	});

	test('expired files are deleted', async () => {
		const file = await stageBytes('u3', png());
		const usage = await sweep(file.expiresAt + 1);
		expect(usage.get('u3')).toBeUndefined();
		const { name, e, s } = parts(file.url);
		expect(await openStaged(name, e, s)).toBeNull();
	});

	test('only public https URLs are fetched', () => {
		expect(checkFetchUrl('https://raw.githubusercontent.com/a/b/main/v.mp4').host).toBe(
			'raw.githubusercontent.com'
		);
		expect(() => checkFetchUrl('http://example.com/a.mp4')).toThrow(/Only https/);
		expect(() => checkFetchUrl('https://127.0.0.1/a.mp4')).toThrow(/not a public host/);
		expect(() => checkFetchUrl('https://runner/a.mp4')).not.toThrow();
		expect(() => checkFetchUrl('https://printer.local/a.mp4')).toThrow(/not a public host/);
		expect(() => checkFetchUrl('https://u:p@example.com/a.mp4')).toThrow(/credentials/);
		expect(() => checkFetchUrl('https://example.com:8443/a.mp4')).toThrow(/default https port/);
	});
});
