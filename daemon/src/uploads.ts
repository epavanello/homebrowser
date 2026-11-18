/**
 * Files for scripts' `<input type=file>` (`locator.setInputFiles(urls)`). A script never names a
 * path on the owner's machine: it gives https URLs, and the daemon downloads them into a folder
 * of its own for that run, deleted when the run ends. A compromised relay can therefore make the
 * browser upload only files that are already public on the web, never the owner's own files.
 *
 * Each download is checked:
 * - https on the default port, no credentials in the URL, at most a few redirects (each checked);
 * - every address the host resolves to must be public (no loopback, private, link-local, CGNAT,
 *   multicast or reserved ranges), checked at connection time so DNS rebinding cannot slip a
 *   private address in;
 * - the content type must be an image or a video of a short list (no SVG, no HTML);
 * - size caps per file and per run, enforced while streaming (Content-Length is not trusted).
 */
import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:https';
import type { IncomingMessage } from 'node:http';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	MAX_UPLOAD_FILE_BYTES,
	MAX_UPLOAD_FILES,
	MAX_UPLOAD_RUN_BYTES,
	UPLOAD_CONTENT_TYPES
} from 'protocol';
import { RpcFailure } from './errors.ts';

const MAX_REDIRECTS = 3;
const MAX_URL_CHARS = 2000;
/** A download that receives nothing for this long fails */
const IDLE_MS = 30_000;

/** Root of the runs' folders; emptied when the daemon starts */
export const UPLOADS_ROOT = join(tmpdir(), 'homebrowser-uploads');

const bad = (message: string) => new RpcFailure('BAD_INPUT', message);

const blockedV4 = new BlockList();
const blockedV6 = new BlockList();
for (const [network, prefix] of [
	['0.0.0.0', 8],
	['10.0.0.0', 8],
	['100.64.0.0', 10],
	['127.0.0.0', 8],
	['169.254.0.0', 16],
	['172.16.0.0', 12],
	['192.0.0.0', 24],
	['192.0.2.0', 24],
	['192.88.99.0', 24],
	['192.168.0.0', 16],
	['198.18.0.0', 15],
	['198.51.100.0', 24],
	['203.0.113.0', 24],
	['224.0.0.0', 4],
	['240.0.0.0', 4]
] as const) {
	blockedV4.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
	['::', 128],
	['::1', 128],
	['64:ff9b::', 96],
	['64:ff9b:1::', 48],
	['100::', 64],
	['2001::', 23],
	['2001:db8::', 32],
	['2002::', 16],
	['fc00::', 7],
	['fe80::', 10],
	['fec0::', 10],
	['ff00::', 8]
] as const) {
	blockedV6.addSubnet(network, prefix, 'ipv6');
}

/** Whether an IP address is on the public internet (IPv4-mapped IPv6 is judged as IPv4) */
export function isPublicAddress(address: string): boolean {
	const dotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address);
	if (dotted) return isPublicAddress(dotted[1]!);
	const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(address);
	if (hex) {
		const [high, low] = [parseInt(hex[1]!, 16), parseInt(hex[2]!, 16)];
		return isPublicAddress(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
	}
	const family = isIP(address);
	if (family === 4) return !blockedV4.check(address, 'ipv4');
	if (family === 6) return !blockedV6.check(address, 'ipv6');
	return false;
}

/** Checks one URL a script gives; returns it parsed, or throws BAD_INPUT naming the problem */
export function checkUploadUrl(value: unknown): URL {
	if (typeof value !== 'string' || !value || value.length > MAX_URL_CHARS) {
		throw bad('setInputFiles takes https URLs (strings), not paths.');
	}
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		throw bad(`"${value.slice(0, 100)}" is not a URL: setInputFiles takes https URLs, not paths.`);
	}
	if (url.protocol !== 'https:') throw bad(`Only https URLs can be uploaded (${url.protocol}).`);
	if (url.username || url.password) throw bad('Upload URLs cannot carry credentials.');
	if (url.port && url.port !== '443') throw bad('Upload URLs use the default https port.');
	const host = url.hostname.replace(/^\[|\]$/g, '');
	if (isIP(host) && !isPublicAddress(host)) {
		throw bad(`${host} is not a public address: files come from the public web only.`);
	}
	if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
		throw bad(`${host} is not a public host: files come from the public web only.`);
	}
	return url;
}

/** `image/jpeg; charset=…` → `jpg`, or null when the type is not allowed */
export function extensionFor(contentType: string | undefined): string | null {
	const type = (contentType ?? '').split(';')[0]!.trim().toLowerCase();
	return UPLOAD_CONTENT_TYPES[type] ?? null;
}

/** dns.lookup that refuses non-public answers: the check happens on the address connected to */
export const publicLookup: LookupFunction = (hostname, options, callback) => {
	dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
		if (error) return callback(error, '', 0);
		const list = addresses as unknown as LookupAddress[];
		const refused = list.find((entry) => !isPublicAddress(entry.address));
		if (!list.length || refused) {
			const failure = new RpcFailure(
				'BAD_INPUT',
				`${hostname} resolves to ${refused?.address ?? 'nothing'}, not a public address: files come from the public web only.`
			);
			return callback(failure as NodeJS.ErrnoException, '', 0);
		}
		if ((options as { all?: boolean }).all) {
			return (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, list);
		}
		callback(null, list[0]!.address, list[0]!.family);
	});
};

function get(url: URL, signal: AbortSignal): Promise<IncomingMessage> {
	return new Promise((resolve, reject) => {
		const req = request(
			url,
			{
				method: 'GET',
				lookup: publicLookup,
				signal,
				headers: { accept: 'image/*,video/*', 'user-agent': 'Mozilla/5.0 Homebrowser' }
			},
			resolve
		);
		req.setTimeout(IDLE_MS, () => req.destroy(new Error(`${url.host} did not answer in time.`)));
		req.on('error', reject);
		req.end();
	});
}

export type Downloaded = { path: string; bytes: number; contentType: string };

/**
 * Downloads one URL into `dir` as `<index>.<ext>`. `budget` is what the run may still use;
 * `onBytes` reports progress.
 */
export async function download(
	raw: string,
	dir: string,
	index: number,
	budget: number,
	signal: AbortSignal,
	onBytes: (bytes: number) => void = () => {}
): Promise<Downloaded> {
	let url = checkUploadUrl(raw);
	for (let hop = 0; ; hop++) {
		const response = await get(url, signal);
		const status = response.statusCode ?? 0;
		if (status >= 300 && status < 400 && response.headers.location) {
			response.resume();
			if (hop >= MAX_REDIRECTS) throw bad(`${raw.slice(0, 100)}: too many redirects.`);
			url = checkUploadUrl(new URL(response.headers.location, url).toString());
			continue;
		}
		if (status !== 200) {
			response.resume();
			throw bad(`${url.host} answered ${status} for ${raw.slice(0, 100)}.`);
		}
		const contentType = (response.headers['content-type'] ?? '').split(';')[0]!.trim();
		const ext = extensionFor(contentType);
		if (!ext) {
			response.resume();
			throw bad(
				`${raw.slice(0, 100)} is ${contentType || 'untyped'}: only images and videos (${Object.keys(UPLOAD_CONTENT_TYPES).join(', ')}) can be uploaded.`
			);
		}
		const cap = Math.min(MAX_UPLOAD_FILE_BYTES, budget);
		const announced = Number(response.headers['content-length'] ?? 0);
		if (announced > cap) {
			response.resume();
			throw bad(`${raw.slice(0, 100)} is too large (${announced} bytes, at most ${cap}).`);
		}
		const path = join(dir, `${index + 1}.${ext}`);
		let bytes = 0;
		await new Promise<void>((resolve, reject) => {
			const file = createWriteStream(path, { flags: 'wx' });
			const fail = (error: Error) => {
				response.destroy();
				file.destroy();
				reject(error);
			};
			response.setTimeout(IDLE_MS, () => fail(new Error(`${url.host} stopped sending.`)));
			response.on('data', (chunk: Buffer) => {
				bytes += chunk.length;
				onBytes(chunk.length);
				if (bytes > cap) fail(bad(`${raw.slice(0, 100)} is too large (more than ${cap} bytes).`));
			});
			response.on('error', fail);
			file.on('error', fail);
			file.on('finish', () => resolve());
			response.pipe(file);
		});
		if (bytes === 0) throw bad(`${raw.slice(0, 100)} is empty.`);
		return { path, bytes, contentType };
	}
}

/** Checks the list a script gives (before any network access) */
export function checkUploadList(value: unknown): string[] {
	if (!Array.isArray(value) || value.length === 0 || value.length > MAX_UPLOAD_FILES) {
		throw bad(`setInputFiles takes 1 to ${MAX_UPLOAD_FILES} https URLs.`);
	}
	return value.map((entry) => checkUploadUrl(entry).toString());
}

type Batch = {
	key: string;
	done: Promise<Downloaded[]>;
	files: Downloaded[] | null;
	error: Error | null;
	received: number;
};

type RunFiles = {
	dir: string | null;
	used: number;
	batches: Map<string, Batch>;
	abort: AbortController;
};

/** The downloads of every run, each in its own folder */
export class Uploads {
	#runs = new Map<string, RunFiles>();
	#root: string;
	#cleared: Promise<void>;

	constructor(root = UPLOADS_ROOT) {
		this.#root = root;
		// Leftovers of a previous daemon (killed mid-run) are never reused
		this.#cleared = rm(root, { recursive: true, force: true }).catch(() => {});
	}

	/**
	 * Starts (or continues) downloading `urls` for a run and waits up to `waitMs`. Returns the
	 * files, or null while they are still downloading (with the bytes received so far).
	 */
	async prepare(
		runId: string,
		urls: string[],
		waitMs: number
	): Promise<{ files: Downloaded[] | null; received: number }> {
		let run = this.#runs.get(runId);
		if (!run) {
			run = { dir: null, used: 0, batches: new Map(), abort: new AbortController() };
			this.#runs.set(runId, run);
		}
		const key = JSON.stringify(urls);
		let batch = run.batches.get(key);
		if (!batch) {
			const state = run;
			const created: Batch = {
				key,
				files: null,
				error: null,
				received: 0,
				done: (async () => {
					if (!state.dir) {
						await this.#cleared;
						await mkdir(this.#root, { recursive: true, mode: 0o700 });
						state.dir = await mkdtemp(join(this.#root, 'run-'));
					}
					const base = state.batches.size * MAX_UPLOAD_FILES;
					const files: Downloaded[] = [];
					for (const [index, url] of urls.entries()) {
						const file = await download(
							url,
							state.dir,
							base + index,
							MAX_UPLOAD_RUN_BYTES - state.used,
							state.abort.signal,
							(bytes) => {
								created.received += bytes;
								state.used += bytes;
							}
						);
						files.push(file);
					}
					return files;
				})()
			};
			created.done.then(
				(files) => (created.files = files),
				(error: Error) => (created.error = error)
			);
			run.batches.set(key, created);
			batch = created;
		}
		await Promise.race([
			batch.done.catch(() => {}),
			new Promise((resolve) => setTimeout(resolve, waitMs).unref())
		]);
		if (batch.error) {
			// A failed batch can be retried by calling again
			run.batches.delete(key);
			throw batch.error instanceof RpcFailure
				? batch.error
				: new RpcFailure('BAD_INPUT', `Download failed: ${batch.error.message}`);
		}
		return { files: batch.files, received: batch.received };
	}

	/** Stops the run's downloads and deletes its folder */
	async end(runId: string): Promise<void> {
		const run = this.#runs.get(runId);
		if (!run) return;
		this.#runs.delete(runId);
		run.abort.abort();
		await Promise.allSettled([...run.batches.values()].map((batch) => batch.done));
		if (run.dir) await rm(run.dir, { recursive: true, force: true }).catch(() => {});
	}
}
