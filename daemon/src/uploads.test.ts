import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { assessUpload, type ElementFacts } from './guard.ts';
import {
	checkUploadList,
	checkUploadUrl,
	publicLookup,
	extensionFor,
	isPublicAddress,
	Uploads
} from './uploads.ts';

test('uploads: only public addresses', () => {
	for (const address of ['8.8.8.8', '151.101.1.140', '2606:4700::6810:84e5', '::ffff:8.8.8.8']) {
		assert.equal(isPublicAddress(address), true, address);
	}
	for (const address of [
		'127.0.0.1',
		'10.1.2.3',
		'172.20.0.1',
		'192.168.1.10',
		'169.254.169.254',
		'100.64.0.1',
		'0.0.0.0',
		'224.0.0.1',
		'::1',
		'::',
		'fe80::1',
		'fd00::1',
		'::ffff:127.0.0.1',
		'::ffff:192.168.0.1',
		'::ffff:7f00:1',
		'not an ip'
	]) {
		assert.equal(isPublicAddress(address), false, address);
	}
});

test('uploads: URLs are https on public hosts, without credentials or ports', () => {
	assert.equal(checkUploadUrl('https://example.com/a.jpg').host, 'example.com');
	assert.throws(() => checkUploadUrl('/Users/me/.ssh/id_rsa'), /not a URL/);
	assert.throws(() => checkUploadUrl('file:///etc/passwd'), /Only https/);
	assert.throws(() => checkUploadUrl('http://example.com/a.jpg'), /Only https/);
	assert.throws(() => checkUploadUrl('https://user:pw@example.com/a.jpg'), /credentials/);
	assert.throws(() => checkUploadUrl('https://example.com:8443/a.jpg'), /default https port/);
	assert.throws(() => checkUploadUrl('https://127.0.0.1/a.jpg'), /not a public address/);
	assert.throws(() => checkUploadUrl('https://[::1]/a.jpg'), /not a public address/);
	assert.throws(() => checkUploadUrl('https://192.168.1.1/a.jpg'), /not a public address/);
	assert.throws(() => checkUploadUrl('https://localhost/a.jpg'), /not a public host/);
	assert.throws(() => checkUploadUrl('https://printer.local/a.jpg'), /not a public host/);
	assert.throws(() => checkUploadUrl(42), /https URLs/);
	assert.throws(() => checkUploadList([]), /1 to 20/);
	assert.throws(() => checkUploadList(new Array(21).fill('https://example.com/a.jpg')), /1 to 20/);
	assert.deepEqual(checkUploadList(['https://example.com/a.jpg']), ['https://example.com/a.jpg']);
});

test('uploads: images and videos only (no SVG, no HTML)', () => {
	assert.equal(extensionFor('image/jpeg'), 'jpg');
	assert.equal(extensionFor('Video/MP4; codecs=avc1'), 'mp4');
	assert.equal(extensionFor('video/quicktime'), 'mov');
	assert.equal(extensionFor('image/svg+xml'), null);
	assert.equal(extensionFor('text/html'), null);
	assert.equal(extensionFor('application/octet-stream'), null);
	assert.equal(extensionFor(undefined), null);
});

test('uploads: a host resolving to a private address is refused at connection time', async () => {
	const error = await new Promise<Error | null>((resolve) =>
		publicLookup('localhost', {}, (failure) => resolve(failure))
	);
	assert.match(String(error?.message), /not a public address/);
});

test('uploads: a run folder is created under the root and deleted at the end', async () => {
	const root = await mkdtemp(join(tmpdir(), 'hb-uploads-root-'));
	const uploads = new Uploads(join(root, 'uploads'));
	await assert.rejects(uploads.prepare('run-1', ['https://10.0.0.1/x.jpg'], 5000), /public/);
	await uploads.end('run-1');
	const left = await readdir(join(root, 'uploads')).catch(() => []);
	assert.deepEqual(left, []);
	await rm(root, { recursive: true, force: true });
});

const facts = (overrides: Partial<ElementFacts>): ElementFacts => ({
	tag: 'input',
	type: 'file',
	role: '',
	name: '',
	autocomplete: '',
	fieldHints: '',
	isSubmit: false,
	href: '',
	frameHost: 'x.com',
	form: null,
	...overrides
});
const config = { blockedHosts: [], extraConfirmWords: [], extraPaymentHosts: [] };
const page = { url: 'https://x.com/compose/post', host: 'x.com' };

test('guard: files go only to a file input, never on payment pages', () => {
	assert.deepEqual(assessUpload(facts({}), page, config), { verdict: 'allow' });
	assert.equal(assessUpload(facts({ type: 'text' }), page, config).verdict, 'block');
	assert.equal(
		assessUpload(facts({ tag: 'button', type: 'submit' }), page, config).verdict,
		'block'
	);
	assert.equal(assessUpload(null, page, config).verdict, 'block');
	assert.equal(assessUpload(facts({ frameHost: 'js.stripe.com' }), page, config).verdict, 'block');
	assert.equal(
		assessUpload(
			facts({}),
			{ url: 'https://checkout.paypal.com/', host: 'checkout.paypal.com' },
			config
		).verdict,
		'block'
	);
});
