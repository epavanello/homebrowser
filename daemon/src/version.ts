/**
 * Which code this daemon runs, found once at startup and sent to the relay in `hello`, so the
 * owner can tell whether it is behind the relay (an update that did not restart the service).
 *
 * - Docker: the image bakes `daemon/version.json` at build time (no git inside the image).
 * - Native: `git` in the checkout the daemon runs from.
 * - Otherwise `SOURCE_COMMIT` / `SOURCE_COMMIT_DATE` from the environment.
 *
 * Every step is best effort with short timeouts: a missing git, a foreign-owned checkout or a
 * broken file give nulls, never a failed start.
 */
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CodeVersion } from 'protocol';

export const DAEMON_DIR = fileURLToPath(new URL('..', import.meta.url));
const BAKED_FILE = join(DAEMON_DIR, 'version.json');
const GIT_TIMEOUT_MS = 3000;

const UNKNOWN: CodeVersion = { commit: null, date: null, dirty: null };
const COMMIT = /^[0-9a-f]{7,64}$/i;

function git(args: string[], cwd: string): Promise<string> {
	return new Promise((resolve, reject) => {
		execFile(
			'git',
			args,
			{ cwd, timeout: GIT_TIMEOUT_MS, windowsHide: true, maxBuffer: 1024 * 1024 },
			(error, stdout) => (error ? reject(error) : resolve(stdout.trim()))
		);
	});
}

const commitOrNull = (value: unknown) =>
	typeof value === 'string' && COMMIT.test(value.trim()) ? value.trim().toLowerCase() : null;

const dateOrNull = (value: unknown) =>
	typeof value === 'string' && value.trim() && !Number.isNaN(Date.parse(value.trim()))
		? value.trim()
		: null;

/** The checkout's HEAD, its commit date and whether tracked files were edited; null outside git */
export async function gitVersion(cwd: string): Promise<CodeVersion | null> {
	const commit = commitOrNull(await git(['rev-parse', 'HEAD'], cwd).catch(() => null));
	if (!commit) return null;
	const [date, status] = await Promise.all([
		git(['log', '-1', '--format=%cI'], cwd).catch(() => null),
		git(['status', '--porcelain', '--untracked-files=no'], cwd).catch(() => null)
	]);
	return { commit, date: dateOrNull(date), dirty: status === null ? null : status.length > 0 };
}

/** `version.json` written by the Docker build: `{ "commit": "…", "date": "…" }` */
export function parseBaked(text: string): CodeVersion | null {
	try {
		const data = JSON.parse(text) as Record<string, unknown>;
		const commit = commitOrNull(data.commit);
		if (!commit) return null;
		return {
			commit,
			date: dateOrNull(data.date),
			dirty: typeof data.dirty === 'boolean' ? data.dirty : null
		};
	} catch {
		return null;
	}
}

export function envVersion(env: NodeJS.ProcessEnv): CodeVersion | null {
	const commit = commitOrNull(env.SOURCE_COMMIT);
	return commit ? { commit, date: dateOrNull(env.SOURCE_COMMIT_DATE), dirty: null } : null;
}

export async function codeVersion(): Promise<CodeVersion> {
	const baked = await readFile(BAKED_FILE, 'utf8').then(parseBaked, () => null);
	return baked ?? (await gitVersion(DAEMON_DIR)) ?? envVersion(process.env) ?? { ...UNKNOWN };
}

/** For the startup log: `9e58494 (2026-11-22T17:30:00Z)`, `+ local changes`, or `unknown` */
export function describeVersion(version: CodeVersion): string {
	if (!version.commit) return 'unknown';
	const date = version.date ? ` (${version.date})` : '';
	return `${version.commit.slice(0, 7)}${date}${version.dirty ? ' + local changes' : ''}`;
}
