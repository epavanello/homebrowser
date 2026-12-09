/**
 * Staged files: images and videos an agent hands the relay so that a script can upload them in
 * the owner's browser (`locator.setInputFiles(url)`, the media of `x.post`, …).
 *
 * The daemon uploads only files it downloads from public https URLs, never paths on the owner's
 * machine (`daemon/src/uploads.ts`). An agent whose file exists only in its own sandbox stages
 * it here and gets such a URL back (`file_stage`):
 * - `data`: the bytes in base64, for small files (the request body limit applies);
 * - `url`: a public file the relay fetches, checked like the daemon's downloads (https on 443,
 *   public addresses only, checked at connection time, a few checked redirects, size caps while
 *   streaming), useful when a host serves media with a generic type;
 * - neither: a signed PUT link the agent's shell sends the bytes to (`curl -T file "<link>"`),
 *   for large files. `server.js` streams that PUT straight to disk, before SvelteKit and its body
 *   limit.
 *
 * The type comes from the bytes, never from what the sender claims: only the image and video
 * types the daemon accepts (no SVG, no HTML), served with nosniff and a sandbox CSP. Links are
 * signed (HMAC, key derived from BETTER_AUTH_SECRET) and short-lived; a file is deleted when its
 * link expires, and a quota per owner caps what is kept. Files live next to the database on the
 * data volume (the container's root and /tmp are read-only or tiny).
 */
import { BETTER_AUTH_SECRET, DATABASE_URL, ORIGIN } from '$app/env/private';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { createWriteStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { MAX_UPLOAD_FILE_BYTES, MAX_UPLOAD_RUN_BYTES, UPLOAD_CONTENT_TYPES } from 'protocol';
import { isLocalHostname, isPublicAddress } from 'protocol/net';

/** A staged file's link works this long after the file arrived */
export const FILE_TTL_MS = 60 * 60_000;
/** A PUT link works this long */
export const PUT_TTL_MS = 15 * 60_000;
/** What one owner may keep staged at once */
export const QUOTA_BYTES = MAX_UPLOAD_RUN_BYTES;
/** Largest file accepted inline in base64 (the relay's request body limit is 1 MB) */
export const MAX_INLINE_BYTES = 700 * 1024;
const MAX_REDIRECTS = 3;
const IDLE_MS = 30_000;
const ID = /^[A-Za-z0-9_-]{22}$/;

export class StageError extends Error {
	status: number;
	constructor(message: string, status = 400) {
		super(message);
		this.status = status;
	}
}

type Meta = {
	userId: string;
	state: 'waiting' | 'receiving' | 'ready';
	contentType: string | null;
	ext: string | null;
	bytes: number;
	createdAt: number;
	expiresAt: number;
};

export type Staged = {
	id: string;
	url: string;
	contentType: string;
	bytes: number;
	expiresAt: number;
};
export type Slot = { id: string; put: string; expiresAt: number };

// ─── Storage ────────────────────────────────────────────────────────────────────────────────

/** Next to a file database (`file:/data/relay.db` → `/data/staged`), else the temp folder */
export function stagedRoot(databaseUrl = DATABASE_URL): string {
	if (databaseUrl?.startsWith('file:')) {
		const path = databaseUrl.slice('file:'.length).split('?')[0]!;
		if (path && path !== ':memory:') return join(dirname(resolve(path)), 'staged');
	}
	return join(tmpdir(), 'homebrowser-staged');
}

const paths = (id: string) => {
	const root = stagedRoot();
	return {
		root,
		meta: join(root, `${id}.json`),
		file: join(root, `${id}.bin`),
		part: join(root, `${id}.part`),
		lock: join(root, `${id}.lock`)
	};
};

async function readMeta(id: string): Promise<Meta | null> {
	try {
		return JSON.parse(await readFile(paths(id).meta, 'utf8')) as Meta;
	} catch {
		return null;
	}
}

async function remove(id: string): Promise<void> {
	const p = paths(id);
	await Promise.all([p.meta, p.file, p.part, p.lock].map((path) => rm(path, { force: true })));
}

/** Deletes expired files (and leftovers without metadata); returns what each owner still keeps */
export async function sweep(now = Date.now()): Promise<Map<string, number>> {
	const usage = new Map<string, number>();
	const root = stagedRoot();
	let names: string[];
	try {
		names = await readdir(root);
	} catch {
		return usage;
	}
	const ids = new Set(names.map((name) => name.split('.')[0]!).filter((id) => ID.test(id)));
	for (const id of ids) {
		const meta = await readMeta(id);
		if (!meta) {
			// A file whose metadata is gone (crash mid-write) older than a PUT link is garbage
			const old = await stat(paths(id).part)
				.then((s) => now - s.mtimeMs > PUT_TTL_MS)
				.catch(() => true);
			if (old) await remove(id);
			continue;
		}
		if (meta.expiresAt < now) {
			await remove(id);
			continue;
		}
		if (meta.state === 'ready') usage.set(meta.userId, (usage.get(meta.userId) ?? 0) + meta.bytes);
	}
	return usage;
}

async function room(userId: string): Promise<number> {
	const used = (await sweep()).get(userId) ?? 0;
	const left = QUOTA_BYTES - used;
	if (left <= 0) {
		throw new StageError(
			`Staged files are full (${Math.round(QUOTA_BYTES / 2 ** 20)} MB kept per owner): wait for older ones to expire (${FILE_TTL_MS / 60_000} min).`,
			429
		);
	}
	return Math.min(left, MAX_UPLOAD_FILE_BYTES);
}

// ─── Links ──────────────────────────────────────────────────────────────────────────────────

const key = () =>
	createHash('sha256')
		.update(`staged-files:${BETTER_AUTH_SECRET ?? ''}`)
		.digest();

const sign = (method: 'GET' | 'PUT', id: string, expires: number) =>
	createHmac('sha256', key()).update(`${method}|${id}|${expires}`).digest('base64url');

function link(method: 'GET' | 'PUT', id: string, ext: string | null, expires: number): string {
	const query = new URLSearchParams({ e: String(expires), s: sign(method, id, expires) });
	return `${ORIGIN}/staged/${id}${ext ? `.${ext}` : ''}?${query}`;
}

export function verify(
	method: 'GET' | 'PUT',
	id: string,
	expires: string,
	signature: string
): boolean {
	const when = Number(expires);
	if (!ID.test(id) || !Number.isFinite(when) || when < Date.now() || !BETTER_AUTH_SECRET)
		return false;
	const expected = Buffer.from(sign(method, id, when));
	const given = Buffer.from(signature);
	return expected.length === given.length && timingSafeEqual(expected, given);
}

/** `abc….mp4` → id and extension, or null */
export function parseName(name: string): { id: string; ext: string | null } | null {
	const match = /^([A-Za-z0-9_-]{22})(?:\.([a-z0-9]{2,4}))?$/.exec(name);
	return match ? { id: match[1]!, ext: match[2] ?? null } : null;
}

// ─── Types from the bytes ───────────────────────────────────────────────────────────────────

const ascii = (bytes: Uint8Array, from: number, to: number) =>
	String.fromCharCode(...bytes.subarray(from, to));

/** The content type of a file from its first bytes, among the types the daemon uploads */
export function sniff(head: Uint8Array): string | null {
	if (head.length < 12) return null;
	if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg';
	if (ascii(head, 0, 8) === '\x89PNG\r\n\x1a\n') return 'image/png';
	if (/^GIF8[79]a$/.test(ascii(head, 0, 6))) return 'image/gif';
	if (ascii(head, 0, 4) === 'RIFF' && ascii(head, 8, 12) === 'WEBP') return 'image/webp';
	if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) {
		// Matroska; only its WebM flavour is accepted (the DocType is near the start)
		return ascii(head, 0, Math.min(head.length, 64)).includes('webm') ? 'video/webm' : null;
	}
	if (ascii(head, 4, 8) === 'ftyp') {
		const brand = ascii(head, 8, 12);
		if (brand === 'qt  ') return 'video/quicktime';
		if (['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'hevm', 'hevs'].includes(brand))
			return 'image/heic';
		if (['mif1', 'msf1'].includes(brand)) return 'image/heif';
		if (['avif', 'avis'].includes(brand)) return 'image/avif';
		if (brand.startsWith('M4V')) return 'video/x-m4v';
		if (brand.startsWith('M4A') || brand === 'crx ') return null;
		return 'video/mp4';
	}
	return null;
}

const KINDS = Object.keys(UPLOAD_CONTENT_TYPES).join(', ');

// ─── Writing ────────────────────────────────────────────────────────────────────────────────

/** Streams `body` into the file of `id`, at most `cap` bytes; returns the size and first bytes */
async function writeBody(
	id: string,
	body: Readable,
	cap: number
): Promise<{ bytes: number; head: Buffer }> {
	const p = paths(id);
	await mkdir(p.root, { recursive: true, mode: 0o700 });
	let bytes = 0;
	const head: Buffer[] = [];
	let headBytes = 0;
	await new Promise<void>((done, fail) => {
		const file = createWriteStream(p.part, { flags: 'w', mode: 0o600 });
		const stop = (error: Error) => {
			body.destroy();
			file.destroy();
			fail(error);
		};
		const idle = setTimeout(() => stop(new StageError('The upload stopped sending.')), IDLE_MS);
		body.on('data', (chunk: Buffer) => {
			idle.refresh();
			bytes += chunk.length;
			if (headBytes < 64) {
				head.push(chunk.subarray(0, 64 - headBytes));
				headBytes += Math.min(chunk.length, 64 - headBytes);
			}
			if (bytes > cap) stop(new StageError(`The file is too large (more than ${cap} bytes).`, 413));
		});
		body.on('error', (error) => stop(error));
		file.on('error', (error) => stop(error));
		file.on('finish', () => {
			clearTimeout(idle);
			done();
		});
		body.pipe(file);
	});
	return { bytes, head: Buffer.concat(head) };
}

/** Writes a file for `id` and makes it ready; the type comes from its bytes */
async function store(
	id: string,
	userId: string,
	createdAt: number,
	body: Readable,
	cap: number
): Promise<Staged> {
	const p = paths(id);
	try {
		const { bytes, head } = await writeBody(id, body, cap);
		if (bytes === 0) throw new StageError('The file is empty.');
		const contentType = sniff(head);
		if (!contentType) {
			throw new StageError(`Not an image or video the browser can upload (${KINDS}).`, 415);
		}
		const ext = UPLOAD_CONTENT_TYPES[contentType]!;
		await rename(p.part, p.file);
		const expiresAt = Date.now() + FILE_TTL_MS;
		const meta: Meta = { userId, state: 'ready', contentType, ext, bytes, createdAt, expiresAt };
		await writeFile(p.meta, JSON.stringify(meta), { mode: 0o600 });
		return { id, url: link('GET', id, ext, expiresAt), contentType, bytes, expiresAt };
	} catch (error) {
		await remove(id);
		throw error;
	}
}

const newId = () => randomBytes(16).toString('base64url');

/** Bytes given inline (base64) */
export async function stageBytes(userId: string, bytes: Uint8Array): Promise<Staged> {
	if (bytes.byteLength > MAX_INLINE_BYTES) {
		throw new StageError(
			`Inline files are at most ${MAX_INLINE_BYTES / 1024} KB: call file_stage without data for a PUT link, or give url.`,
			413
		);
	}
	const cap = await room(userId);
	return store(newId(), userId, Date.now(), Readable.from([Buffer.from(bytes)]), cap);
}

/** A PUT link for the agent's shell; the file becomes ready when the PUT completes */
export async function stageSlot(userId: string): Promise<Slot> {
	await room(userId);
	const id = newId();
	const p = paths(id);
	const now = Date.now();
	const expiresAt = now + PUT_TTL_MS;
	await mkdir(p.root, { recursive: true, mode: 0o700 });
	const meta: Meta = {
		userId,
		state: 'waiting',
		contentType: null,
		ext: null,
		bytes: 0,
		createdAt: now,
		expiresAt
	};
	await writeFile(p.meta, JSON.stringify(meta), { mode: 0o600, flag: 'wx' });
	return { id, put: link('PUT', id, null, expiresAt), expiresAt };
}

/** The body of a PUT on a signed link */
export async function receive(
	name: string,
	expires: string,
	signature: string,
	body: Readable
): Promise<Staged> {
	const parsed = parseName(name);
	if (!parsed || parsed.ext || !verify('PUT', parsed.id, expires, signature)) {
		throw new StageError(
			'This upload link is not valid or has expired: call file_stage again.',
			403
		);
	}
	const meta = await readMeta(parsed.id);
	if (!meta) throw new StageError('This upload link has expired: call file_stage again.', 403);
	if (meta.state !== 'waiting') throw new StageError('This upload link was already used.', 409);
	// Claim the slot before streaming (an exclusive create), so two PUTs on one link cannot both write
	try {
		await writeFile(paths(parsed.id).lock, '', { flag: 'wx', mode: 0o600 });
	} catch {
		throw new StageError('This upload link was already used.', 409);
	}
	const claimed: Meta = { ...meta, state: 'receiving', expiresAt: Date.now() + PUT_TTL_MS };
	await writeFile(paths(parsed.id).meta, JSON.stringify(claimed), { mode: 0o600 });
	try {
		const cap = await room(meta.userId);
		return await store(parsed.id, meta.userId, meta.createdAt, body, cap);
	} catch (error) {
		await remove(parsed.id);
		throw error;
	}
}

/** A staged file for a GET on a signed link, or null */
export async function openStaged(
	name: string,
	expires: string,
	signature: string
): Promise<{ path: string; contentType: string; bytes: number } | null> {
	const parsed = parseName(name);
	if (!parsed || !verify('GET', parsed.id, expires, signature)) return null;
	const meta = await readMeta(parsed.id);
	if (!meta || meta.state !== 'ready' || !meta.contentType || meta.ext !== parsed.ext) return null;
	if (meta.expiresAt < Date.now()) {
		await remove(parsed.id);
		return null;
	}
	return { path: paths(parsed.id).file, contentType: meta.contentType, bytes: meta.bytes };
}

// ─── Fetching a public URL ──────────────────────────────────────────────────────────────────

/** Checks a URL to fetch; returns it parsed or throws a StageError naming the problem */
export function checkFetchUrl(value: string): URL {
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		throw new StageError(`"${value.slice(0, 100)}" is not a URL.`);
	}
	if (url.protocol !== 'https:')
		throw new StageError(`Only https URLs can be fetched (${url.protocol}).`);
	if (url.username || url.password) throw new StageError('The URL cannot carry credentials.');
	if (url.port && url.port !== '443')
		throw new StageError('The URL must use the default https port.');
	const host = url.hostname.replace(/^\[|\]$/g, '');
	if ((isIP(host) && !isPublicAddress(host)) || isLocalHostname(host)) {
		throw new StageError(`${host} is not a public host: files come from the public web only.`);
	}
	return url;
}

/** dns.lookup that refuses non-public answers: checked on the address actually connected to */
const publicLookup: LookupFunction = (hostname, options, callback) => {
	dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
		if (error) return callback(error, '', 0);
		const list = addresses as unknown as LookupAddress[];
		const refused = list.find((entry) => !isPublicAddress(entry.address));
		if (!list.length || refused) {
			const failure = new StageError(
				`${hostname} is not a public address: files come from the public web only.`
			);
			return callback(failure as unknown as NodeJS.ErrnoException, '', 0);
		}
		if ((options as { all?: boolean }).all) {
			return (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, list);
		}
		callback(null, list[0]!.address, list[0]!.family);
	});
};

function get(url: URL): Promise<IncomingMessage> {
	return new Promise((done, fail) => {
		const req = httpsRequest(
			url,
			{
				method: 'GET',
				lookup: publicLookup,
				headers: { accept: 'image/*,video/*,*/*;q=0.5', 'user-agent': 'Mozilla/5.0 Homebrowser' }
			},
			done
		);
		req.setTimeout(IDLE_MS, () =>
			req.destroy(new StageError(`${url.host} did not answer in time.`))
		);
		req.on('error', fail);
		req.end();
	});
}

/** A public file the relay downloads (its own type is ignored: the bytes decide) */
export async function stageFromUrl(userId: string, raw: string): Promise<Staged> {
	const cap = await room(userId);
	let url = checkFetchUrl(raw);
	for (let hop = 0; ; hop++) {
		const response = await get(url);
		const status = response.statusCode ?? 0;
		if (status >= 300 && status < 400 && response.headers.location) {
			response.resume();
			if (hop >= MAX_REDIRECTS) throw new StageError('Too many redirects.');
			url = checkFetchUrl(new URL(response.headers.location, url).toString());
			continue;
		}
		if (status !== 200) {
			response.resume();
			throw new StageError(`${url.host} answered ${status}.`);
		}
		const announced = Number(response.headers['content-length'] ?? 0);
		if (announced > cap) {
			response.resume();
			throw new StageError(`The file is too large (${announced} bytes, at most ${cap}).`, 413);
		}
		return store(newId(), userId, Date.now(), response, cap);
	}
}

// ─── PUT outside SvelteKit (server.js) ──────────────────────────────────────────────────────

function sendJson(res: ServerResponse, status: number, value: unknown): void {
	res.writeHead(status, {
		'Content-Type': 'application/json; charset=utf-8',
		'Cache-Control': 'no-store',
		'X-Content-Type-Options': 'nosniff',
		'X-Robots-Tag': 'noindex, nofollow'
	});
	res.end(JSON.stringify(value));
}

/** What a finished PUT answers: the link to pass on, and what was stored */
export const putAnswer = (staged: Staged) => ({
	url: staged.url,
	contentType: staged.contentType,
	bytes: staged.bytes,
	expiresAt: new Date(staged.expiresAt).toISOString()
});

/**
 * `PUT /staged/<id>?e=…&s=…` straight from Node, so large files stream to disk without the
 * request body limit of the SvelteKit handler. `server.js` calls it; the route handles dev.
 */
export async function handleStagedPut(req: IncomingMessage, res: ServerResponse): Promise<void> {
	try {
		const url = new URL(req.url ?? '/', 'http://relay');
		const name = decodeURIComponent(url.pathname.slice('/staged/'.length));
		const staged = await receive(
			name,
			url.searchParams.get('e') ?? '',
			url.searchParams.get('s') ?? '',
			req
		);
		sendJson(res, 200, putAnswer(staged));
	} catch (error) {
		req.resume();
		if (error instanceof StageError) sendJson(res, error.status, { error: error.message });
		else {
			console.error('[staged] upload failed', error instanceof Error ? error.name : error);
			sendJson(res, 500, { error: 'The upload failed. Try again.' });
		}
	}
}

(
	globalThis as typeof globalThis & { __homebrowserStagedPut?: typeof handleStagedPut }
).__homebrowserStagedPut = handleStagedPut;
