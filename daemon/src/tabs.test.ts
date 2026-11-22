import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tabsToClose } from './tabs.ts';

const MINUTE = 60_000;
const now = 1_000 * MINUTE;
const tab = (id: string, idleMinutes: number) => ({ id, lastActive: now - idleMinutes * MINUTE });

test('tabs idle for more than 30 minutes are closed, the others stay', () => {
	const tabs = [tab('t1', 0), tab('t2', 31), tab('t3', 29), tab('t4', 120)];
	assert.deepEqual(tabsToClose(tabs, { now, keep: new Set(['t1']) }), ['t4', 't2']);
});

test('kept tabs (active, pending approval, running script) are never closed', () => {
	const tabs = [tab('t1', 90), tab('t2', 90), tab('t3', 90)];
	assert.deepEqual(tabsToClose(tabs, { now, keep: new Set(['t1', 't3']) }), ['t2']);
});

test('the last tab is never closed', () => {
	assert.deepEqual(tabsToClose([tab('t1', 600)], { now, keep: new Set() }), []);
	assert.deepEqual(tabsToClose([tab('t1', 600), tab('t2', 500)], { now, keep: new Set() }), ['t1']);
});

test('over the limit, the least recently used tabs are closed even if not idle yet', () => {
	const tabs = Array.from({ length: 9 }, (_, i) => tab(`t${i + 1}`, 9 - i));
	assert.deepEqual(tabsToClose(tabs, { now, keep: new Set(['t9']) }), ['t1']);
	assert.deepEqual(tabsToClose(tabs, { now, keep: new Set(['t9']), maxTabs: 6 }), [
		't1',
		't2',
		't3'
	]);
	// Idle ones count first
	const mixed = [...tabs, tab('t10', 45)];
	assert.deepEqual(tabsToClose(mixed, { now, keep: new Set(['t9']) }), ['t10', 't1']);
});
