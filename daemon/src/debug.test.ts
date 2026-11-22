import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Coalescer, debugActionToAction, parseReadParams } from './debug.ts';

test('agent-view actions: the agent’s click, type and select by ref, nothing else', () => {
	assert.deepEqual(debugActionToAction({ kind: 'click', ref: 'e12' }), {
		kind: 'click',
		ref: 'e12'
	});
	assert.deepEqual(
		debugActionToAction({ kind: 'type', ref: 'f1e3', text: 'Milano', submit: true }),
		{
			kind: 'type',
			ref: 'f1e3',
			text: 'Milano',
			submit: true
		}
	);
	assert.deepEqual(debugActionToAction({ kind: 'type', ref: 'e3', text: '' }), {
		kind: 'type',
		ref: 'e3',
		text: '',
		submit: false
	});
	assert.deepEqual(debugActionToAction({ kind: 'select', ref: 'e9', values: ['B'] }), {
		kind: 'select',
		ref: 'e9',
		values: ['B']
	});
	// Extra fields never pass through (no locator, no double click, no append)
	assert.deepEqual(
		debugActionToAction({ kind: 'click', ref: 'e1', locator: [['locator', 'x']], double: true }),
		{ kind: 'click', ref: 'e1' }
	);
});

test('agent-view actions: navigation, keys, locators and bad refs are refused', () => {
	for (const raw of [
		null,
		'click',
		{ kind: 'navigate', url: 'https://example.com', ref: 'e1' },
		{ kind: 'press', key: 'Enter', ref: 'e1' },
		{ kind: 'click', locator: [['locator', 'button']] },
		{ kind: 'click', ref: 'button' },
		{ kind: 'click', ref: 'e1 ' },
		{ kind: 'type', ref: 'e1' },
		{ kind: 'type', ref: 'e1', text: 'x'.repeat(5001) },
		{ kind: 'select', ref: 'e1', values: [] },
		{ kind: 'select', ref: 'e1', values: [1] }
	]) {
		assert.throws(() => debugActionToAction(raw), /BAD_INPUT|required|refused|can click|Choose/);
	}
});

test('agent-view reads: the current view, a chunk number or a search', () => {
	assert.deepEqual(parseReadParams({}), { tabId: undefined });
	assert.deepEqual(parseReadParams({ tabId: 't2', page: 3 }), { tabId: 't2', page: 3 });
	assert.deepEqual(parseReadParams({ find: '  price  ', page: 2 }), {
		tabId: undefined,
		find: 'price'
	});
	assert.deepEqual(parseReadParams({ find: '   ' }), { tabId: undefined });
	assert.equal(parseReadParams({ find: 'x'.repeat(300) }).find?.length, 200);
	for (const page of [0, 1.5, 1001, '2']) {
		assert.throws(() => parseReadParams({ page }), /chunk number/);
	}
});

test('coalescing: the same key in flight shares one run, then runs again', async () => {
	const coalescer = new Coalescer<number>();
	let runs = 0;
	let release!: () => void;
	const gate = new Promise<void>((resolve) => (release = resolve));
	const task = async () => {
		runs++;
		await gate;
		return runs;
	};
	const first = coalescer.run('a', task);
	const second = coalescer.run('a', task);
	const other = coalescer.run('b', async () => 99);
	assert.equal(coalescer.size, 2);
	release();
	assert.equal(await first, 1);
	assert.equal(await second, 1);
	assert.equal(await other, 99);
	assert.equal(coalescer.size, 0);
	assert.equal(await coalescer.run('a', task), 2);
	// A failure is shared too, and does not stick
	const failing = coalescer.run('c', async () => {
		throw new Error('boom');
	});
	await assert.rejects(failing, /boom/);
	assert.equal(await coalescer.run('c', async () => 7), 7);
});
