/**
 * Code versions: the relay's (baked in at build time by `vite.config.ts`, never computed per
 * request) and each daemon's (sent in its `hello`), and how they compare, so the owner can tell
 * which side is behind. Owner-only: shown in `machine_list` and the Machines pages, never on
 * public routes or `/health`.
 */
import type { CodeVersion } from 'protocol';
import type { DaemonStatus } from '#lib/server/hub/daemon.ts';

/** Replaced by Vite at build time (`define` in `vite.config.ts`) */
declare const __RELAY_VERSION__: CodeVersion | undefined;

const UNKNOWN: CodeVersion = { commit: null, date: null, dirty: null };

export const relayVersion: CodeVersion =
	typeof __RELAY_VERSION__ === 'undefined' ? UNKNOWN : __RELAY_VERSION__;

const COMMIT = /^[0-9a-f]{7,64}$/i;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** What a daemon reported, checked: anything malformed becomes null (older daemons send nothing) */
export function readCodeVersion(value: unknown): CodeVersion | null {
	if (!value || typeof value !== 'object') return null;
	const data = value as Record<string, unknown>;
	const commit =
		typeof data.commit === 'string' && COMMIT.test(data.commit) ? data.commit.toLowerCase() : null;
	if (!commit) return null;
	const date =
		typeof data.date === 'string' && data.date.length <= 40 && !Number.isNaN(Date.parse(data.date))
			? data.date
			: null;
	return { commit, date, dirty: typeof data.dirty === 'boolean' ? data.dirty : null };
}

/** `2026-11-22T18:30:00+01:00` → `2026-11-22 17:30 UTC` */
export function formatCommitDate(date: string): string {
	const time = new Date(date);
	return Number.isNaN(time.getTime())
		? date
		: `${time.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/** `9e58494 (2026-11-22 17:30 UTC)`, `9e58494` without a date, `unknown` without a commit */
export function formatVersion(version: CodeVersion | null): string {
	if (!version?.commit) return 'unknown';
	const short = version.commit.slice(0, 7);
	return version.date ? `${short} (${formatCommitDate(version.date)})` : short;
}

/** `3d`, `5h`, `<1h` */
function formatGap(ms: number): string {
	if (ms >= DAY) return `${Math.floor(ms / DAY)}d`;
	if (ms >= HOUR) return `${Math.floor(ms / HOUR)}h`;
	return '<1h';
}

export type VersionStatus = 'current' | 'behind' | 'ahead' | 'different' | 'unknown';

export type VersionComparison = {
	status: VersionStatus;
	/** `up to date`, `older than the relay by 3d`, `newer than the relay`, `unknown`, … */
	text: string;
	dirty: boolean;
};

const sameCommit = (a: string, b: string) => a.startsWith(b) || b.startsWith(a);

/** How a daemon's code compares with the relay's: by hash first, then by commit date */
export function compareVersions(
	daemon: CodeVersion | null,
	relay: CodeVersion = relayVersion
): VersionComparison {
	const dirty = daemon?.dirty === true;
	const result = (status: VersionStatus, text: string): VersionComparison => ({
		status,
		text: dirty ? `${text}, modified locally` : text,
		dirty
	});
	if (!daemon?.commit) return { status: 'unknown', text: 'unknown', dirty: false };
	if (!relay.commit) return result('unknown', 'relay version unknown');
	if (sameCommit(daemon.commit, relay.commit)) return result('current', 'up to date');
	const daemonTime = daemon.date ? Date.parse(daemon.date) : NaN;
	const relayTime = relay.date ? Date.parse(relay.date) : NaN;
	if (Number.isNaN(daemonTime) || Number.isNaN(relayTime)) {
		return result('different', 'a different commit from the relay');
	}
	const gap = relayTime - daemonTime;
	if (gap > 0) return result('behind', `older than the relay by ${formatGap(gap)}`);
	if (gap < 0) return result('ahead', 'newer than the relay');
	return result('different', 'a different commit from the relay');
}

/** The relay's own line: `9e58494 (2026-11-22 17:30 UTC)`, with `, modified locally` in dev */
export const relayVersionText = (relay: CodeVersion = relayVersion) =>
	`${formatVersion(relay)}${relay.dirty ? ', modified locally' : ''}`;

/** `Chrome 153.0.8010.36` (patchright reports the bare version number) */
export const browserLabel = (browser: string | null) =>
	!browser ? 'Chrome' : /^\d/.test(browser) ? `Chrome ${browser}` : browser;

/**
 * For "update the daemon" errors: what it runs next to the relay, e.g.
 * ` It runs 1a2b3c4 (2026-11-01 09:00 UTC); the relay runs 9e58494 (2026-11-22 17:30 UTC).`
 * Empty when the daemon does not report its version.
 */
export function versionNote(daemon: CodeVersion | null, relay: CodeVersion = relayVersion): string {
	if (!daemon?.commit) return '';
	return ` It runs ${formatVersion(daemon)}; the relay runs ${relayVersionText(relay)}.`;
}

/**
 * One machine's state: `online, daemon 1a2b3c4 (2026-11-20 09:12 UTC), older than the relay by
 * 2d, Chrome 153.0.8010.36`. The comparison is with the relay's own commit.
 */
export function machineState(
	status: Pick<DaemonStatus, 'online' | 'browser' | 'features' | 'code'>,
	relay: CodeVersion = relayVersion
): string {
	if (!status.online) return 'offline';
	const comparison = compareVersions(status.code, relay);
	const daemon =
		comparison.status === 'unknown' && !status.code
			? 'daemon version unknown'
			: `daemon ${formatVersion(status.code)}, ${comparison.text}`;
	const scripts = status.features.includes('scripts')
		? ''
		: ', daemon too old for plugins (update it)';
	return `online, ${daemon}, ${browserLabel(status.browser)}${scripts}`;
}
