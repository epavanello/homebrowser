import type { CodeVersion } from 'protocol';
import { describe, expect, test } from 'vitest';
import {
	browserLabel,
	compareVersions,
	formatCommitDate,
	formatVersion,
	machineState,
	readCodeVersion,
	relayVersion,
	versionNote
} from './version.ts';

const RELAY_HASH = '9e58494b1cc8514af513939e164182ae802c5115';
const OLD_HASH = '1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d';

const relay: CodeVersion = { commit: RELAY_HASH, date: '2026-11-22T18:30:00+01:00', dirty: null };
const version = (commit: string | null, date: string | null, dirty: boolean | null = false) => ({
	commit,
	date,
	dirty
});

describe('formatting', () => {
	test('commit dates are shown in UTC, to the minute', () => {
		expect(formatCommitDate('2026-11-22T18:30:00+01:00')).toBe('2026-11-22 17:30 UTC');
		expect(formatCommitDate('not a date')).toBe('not a date');
	});

	test('short hash and date, or unknown', () => {
		expect(formatVersion(relay)).toBe('9e58494 (2026-11-22 17:30 UTC)');
		expect(formatVersion(version(RELAY_HASH, null))).toBe('9e58494');
		expect(formatVersion(null)).toBe('unknown');
		expect(formatVersion(version(null, null))).toBe('unknown');
	});

	test('the browser version is labelled', () => {
		expect(browserLabel('153.0.8010.36')).toBe('Chrome 153.0.8010.36');
		expect(browserLabel(null)).toBe('Chrome');
		expect(browserLabel('chrome')).toBe('chrome');
	});
});

describe('compareVersions', () => {
	test('same hash: up to date', () => {
		expect(compareVersions(version(RELAY_HASH, relay.date), relay)).toMatchObject({
			status: 'current',
			text: 'up to date'
		});
		// A short hash (a SOURCE_COMMIT build arg) still matches
		expect(compareVersions(version(RELAY_HASH, null), { ...relay, commit: '9e58494' }).status).toBe(
			'current'
		);
	});

	test('older by days or hours', () => {
		expect(compareVersions(version(OLD_HASH, '2026-11-20T09:12:00Z'), relay).text).toBe(
			'older than the relay by 2d'
		);
		expect(compareVersions(version(OLD_HASH, '2026-11-22T12:00:00Z'), relay).text).toBe(
			'older than the relay by 5h'
		);
		expect(compareVersions(version(OLD_HASH, '2026-11-22T17:10:00Z'), relay)).toMatchObject({
			status: 'behind',
			text: 'older than the relay by <1h'
		});
	});

	test('newer than the relay', () => {
		expect(compareVersions(version(OLD_HASH, '2026-11-23T08:00:00Z'), relay)).toMatchObject({
			status: 'ahead',
			text: 'newer than the relay'
		});
	});

	test('local edits are called out', () => {
		expect(compareVersions(version(RELAY_HASH, relay.date, true), relay).text).toBe(
			'up to date, modified locally'
		);
		expect(compareVersions(version(OLD_HASH, '2026-11-20T09:12:00Z', true), relay).text).toBe(
			'older than the relay by 2d, modified locally'
		);
	});

	test('unknown sides', () => {
		expect(compareVersions(null, relay)).toMatchObject({ status: 'unknown', text: 'unknown' });
		expect(compareVersions(version(OLD_HASH, null), relay).text).toBe(
			'a different commit from the relay'
		);
		expect(compareVersions(version(OLD_HASH, null), version(null, null)).text).toBe(
			'relay version unknown'
		);
	});
});

describe('machineState (machine_list)', () => {
	const online = { online: true, browser: '153.0.8010.36', features: ['scripts', 'view'] };

	test('online daemon with its version and comparison', () => {
		expect(
			machineState({ ...online, code: version(OLD_HASH, '2026-11-20T09:12:00Z') }, relay)
		).toBe(
			'online, daemon 1a2b3c4 (2026-11-20 09:12 UTC), older than the relay by 2d, Chrome 153.0.8010.36'
		);
		expect(machineState({ ...online, code: version(RELAY_HASH, relay.date) }, relay)).toBe(
			'online, daemon 9e58494 (2026-11-22 17:30 UTC), up to date, Chrome 153.0.8010.36'
		);
	});

	test('older daemons that report no version', () => {
		expect(machineState({ ...online, features: [], code: null }, relay)).toBe(
			'online, daemon version unknown, Chrome 153.0.8010.36, daemon too old for plugins (update it)'
		);
	});

	test('offline', () => {
		expect(machineState({ online: false, browser: null, features: [], code: null }, relay)).toBe(
			'offline'
		);
	});
});

describe('readCodeVersion (from the daemon hello)', () => {
	test('keeps a well-formed version', () => {
		expect(
			readCodeVersion({ commit: RELAY_HASH.toUpperCase(), date: relay.date, dirty: true })
		).toEqual({ commit: RELAY_HASH, date: relay.date, dirty: true });
	});

	test('drops what is malformed', () => {
		expect(readCodeVersion(undefined)).toBeNull();
		expect(readCodeVersion({ commit: '<script>' })).toBeNull();
		expect(readCodeVersion({ commit: RELAY_HASH, date: 'soon', dirty: 'yes' })).toEqual({
			commit: RELAY_HASH,
			date: null,
			dirty: null
		});
	});
});

test('the update hint names both versions when known', () => {
	expect(versionNote(null, relay)).toBe('');
	expect(versionNote(version(OLD_HASH, '2026-11-20T09:12:00Z'), relay)).toBe(
		' It runs 1a2b3c4 (2026-11-20 09:12 UTC); the relay runs 9e58494 (2026-11-22 17:30 UTC).'
	);
});

test('the relay version is baked in at build time', () => {
	expect(relayVersion).toHaveProperty('commit');
});
