import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { describeVersion, envVersion, gitVersion, parseBaked } from './version.ts';

const HASH = '9e58494b1cc8514af513939e164182ae802c5115';

describe('baked version.json', () => {
	test('reads commit and date', () => {
		assert.deepEqual(parseBaked(JSON.stringify({ commit: HASH, date: '2026-11-22T17:30:00Z' })), {
			commit: HASH,
			date: '2026-11-22T17:30:00Z',
			dirty: null
		});
	});

	test('a missing or malformed commit is no version', () => {
		assert.equal(parseBaked(JSON.stringify({ commit: '', date: '2026-11-22' })), null);
		assert.equal(parseBaked(JSON.stringify({ commit: 'unknown' })), null);
		assert.equal(parseBaked('not json'), null);
	});

	test('drops an unparseable date', () => {
		assert.equal(parseBaked(JSON.stringify({ commit: HASH, date: 'yesterday' }))?.date, null);
	});
});

test('environment fallback', () => {
	assert.deepEqual(envVersion({ SOURCE_COMMIT: HASH.toUpperCase() }), {
		commit: HASH,
		date: null,
		dirty: null
	});
	assert.equal(envVersion({}), null);
});

test('describeVersion', () => {
	assert.equal(describeVersion({ commit: null, date: null, dirty: null }), 'unknown');
	assert.equal(
		describeVersion({ commit: HASH, date: '2026-11-22T17:30:00Z', dirty: true }),
		'9e58494 (2026-11-22T17:30:00Z) + local changes'
	);
});

describe('gitVersion', () => {
	const dir = mkdtempSync(join(tmpdir(), 'hb-version-'));
	after(() => rmSync(dir, { recursive: true, force: true }));
	const hasGit = (() => {
		try {
			execFileSync('git', ['--version'], { stdio: 'ignore' });
			return true;
		} catch {
			return false;
		}
	})();

	test('null outside a repository', { skip: !hasGit }, async () => {
		assert.equal(await gitVersion(dir), null);
	});

	test('HEAD, date and local edits of a checkout', { skip: !hasGit }, async () => {
		const run = (...args: string[]) =>
			execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
				cwd: dir,
				stdio: 'pipe'
			});
		run('init', '-q');
		writeFileSync(join(dir, 'a.txt'), 'one');
		run('add', 'a.txt');
		run('commit', '-q', '-m', 'first');
		const clean = await gitVersion(dir);
		assert.match(clean?.commit ?? '', /^[0-9a-f]{40}$/);
		assert.ok(clean?.date && !Number.isNaN(Date.parse(clean.date)));
		assert.equal(clean?.dirty, false);
		writeFileSync(join(dir, 'a.txt'), 'two');
		assert.equal((await gitVersion(dir))?.dirty, true);
	});
});
