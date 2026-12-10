import type { ScriptOp, ScriptOpResult } from 'protocol';
import { describe, expect, test } from 'vitest';
import {
	createEngine,
	MAX_RUNS_PER_USER,
	type ApprovalState,
	type EngineDeps
} from './executions.ts';
import type { CallResponse, Runner, RunnerResult } from './runner.ts';

/**
 * A runner that plays a fixed list of operations, like a script calling `browser.op` in order.
 * `ops` may change between runs to simulate a script that takes another path.
 */
function fakeRunner(script: { ops: ScriptOp[] }): Runner {
	return {
		async run(_job, onCall): Promise<RunnerResult> {
			const values: unknown[] = [];
			for (let index = 0; index < script.ops.length; index++) {
				const response: CallResponse = await onCall({
					seq: index + 1,
					path: 'browser.op',
					args: script.ops[index]
				});
				if (response.kind === 'pause') return { status: 'paused', atSeq: index + 1, logs: '' };
				if (response.kind === 'error') {
					return { status: 'failed', code: 'runtime_error', message: response.message, logs: '' };
				}
				values.push((response.value as { value: unknown }).value);
			}
			return { status: 'completed', result: values, logs: '', truncated: false };
		}
	};
}

function setup(ops: ScriptOp[], answer: (op: ScriptOp) => ScriptOpResult) {
	const script = { ops };
	const daemonCalls: ScriptOp[] = [];
	const ended: string[] = [];
	let approval: ApprovalState = { status: 'pending', summary: 'Click "Buy"', outcome: null };
	const deps: EngineDeps = {
		runner: () => fakeRunner(script),
		limits: () => ({ timeoutMs: 1000, maxToolCalls: 100, maxOutputBytes: 1000, memoryMb: 64 }),
		daemon: {
			op: async (_machine, params) => {
				daemonCalls.push(params.op);
				return answer(params.op);
			},
			end: async (_machine, runId) => {
				ended.push(runId);
			}
		},
		busy: async () => null,
		approvals: {
			create: async () => ({ id: 'a1', summary: 'Click "Buy"', reasons: ['It buys.'] }),
			wait: async () => approval,
			result: () => ({ status: 'done', page: null })
		}
	};
	const engine = createEngine(deps);
	const start = () =>
		engine.start({
			userId: 'u1',
			machineId: 'm1',
			machineName: 'home',
			clientName: null,
			label: 'a script',
			plugin: null,
			code: '',
			hosts: ['shop.example']
		});
	return {
		engine,
		deps,
		script,
		daemonCalls,
		ended,
		start,
		decide: (status: ApprovalState['status']) => {
			approval = { ...approval, status };
		}
	};
}

const done = (value: unknown = null): ScriptOpResult => ({
	status: 'done',
	value,
	url: 'https://shop.example/'
});

const goto: ScriptOp = { op: 'goto', url: 'https://shop.example/' };
const buy: ScriptOp = { op: 'click', locator: [['getByRole', 'button', { name: 'Buy' }]] };
const read: ScriptOp = { op: 'read', locator: [['locator', '#total']], read: 'innerText' };

const guarded = (op: ScriptOp): ScriptOpResult =>
	op.op === 'click'
		? {
				status: 'needs_approval',
				pendingId: 'p1',
				review: {
					summary: 'Click "Buy"',
					reasons: ['It buys.'],
					url: 'https://shop.example/',
					host: 'shop.example',
					element: null,
					screenshot: null,
					box: null
				}
			}
		: done(op.op === 'read' ? '€10' : null);

describe('script executions', () => {
	test('a script that needs nobody runs to the end and closes its tab', async () => {
		const t = setup([goto, read], (op) => done(op.op === 'read' ? 'hello' : null));
		const outcome = await t.start();
		expect(outcome).toMatchObject({ status: 'completed', result: [null, 'hello'] });
		expect(t.daemonCalls).toHaveLength(2);
		expect(t.ended).toHaveLength(1);
		expect(t.engine.size).toBe(0);
	});

	test('a guarded step pauses; after approval the run resumes without repeating earlier steps', async () => {
		const t = setup([goto, buy, read], guarded);
		const paused = await t.start();
		expect(paused.status).toBe('paused');
		if (paused.status !== 'paused') return;
		expect(t.ended).toHaveLength(0);

		const waiting = await t.engine.resume('u1', paused.executionId, 10);
		expect(waiting.status).toBe('waiting');

		t.decide('done');
		const finished = await t.engine.resume('u1', paused.executionId, 10);
		expect(finished).toMatchObject({ status: 'completed', result: [null, null, '€10'] });
		// goto and the click ran once each (the click by the approval, not by the script again)
		expect(t.daemonCalls.map((op) => op.op)).toEqual(['goto', 'click', 'read']);
		expect(t.ended).toHaveLength(1);
	});

	test('a rejected step reaches the script as an error', async () => {
		const t = setup([goto, buy, read], guarded);
		const paused = await t.start();
		if (paused.status !== 'paused') throw new Error('expected a pause');
		t.decide('rejected');
		const outcome = await t.engine.resume('u1', paused.executionId, 10);
		expect(outcome).toMatchObject({ status: 'failed' });
		if (outcome.status === 'failed') expect(outcome.message).toMatch(/rejected/);
		expect(t.daemonCalls.map((op) => op.op)).toEqual(['goto', 'click']);
	});

	test('a script that takes another path after the approval is stopped', async () => {
		const t = setup([goto, buy, read], guarded);
		const paused = await t.start();
		if (paused.status !== 'paused') throw new Error('expected a pause');
		t.script.ops = [{ op: 'goto', url: 'https://shop.example/other' }, buy, read];
		t.decide('done');
		const outcome = await t.engine.resume('u1', paused.executionId, 10);
		expect(outcome).toMatchObject({ status: 'failed' });
		if (outcome.status === 'failed') expect(outcome.message).toMatch(/different path/);
	});

	test('only the owner of a paused run can resume it', async () => {
		const t = setup([goto, buy], guarded);
		const paused = await t.start();
		if (paused.status !== 'paused') throw new Error('expected a pause');
		expect((await t.engine.resume('someone-else', paused.executionId, 10)).status).toBe(
			'unavailable'
		);
	});

	test('one account runs a limited number of scripts at a time; others are not affected', async () => {
		const t = setup([goto], () => done());
		let release = () => {};
		const gate = new Promise<void>((resolve) => (release = resolve));
		const blocking: Runner = {
			async run() {
				await gate;
				return { status: 'completed', result: null, logs: '', truncated: false };
			}
		};
		const engine = createEngine({ ...t.deps, runner: () => blocking });
		const input = (userId: string) => ({
			userId,
			machineId: 'm1',
			machineName: 'home',
			clientName: null,
			label: 'a script',
			plugin: null,
			code: '',
			hosts: ['shop.example']
		});
		const running = Array.from({ length: MAX_RUNS_PER_USER }, () => engine.start(input('u1')));
		expect((await engine.start(input('u1'))).status).toBe('unavailable');
		const other = engine.start(input('u2'));
		release();
		for (const run of [...running, other]) expect((await run).status).toBe('completed');
		expect((await engine.start(input('u1'))).status).toBe('completed');
	});
});
