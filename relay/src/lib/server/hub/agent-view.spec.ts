import { beforeEach, describe, expect, test, vi } from 'vitest';

const records: unknown[] = [];
const approvals: unknown[] = [];
const calls: { method: string; params: unknown }[] = [];
let features = ['scripts', 'view', 'debug'];
let answer: (method: string, params: unknown) => unknown = () => ({});
let humanInputs = 0;

vi.mock('$app/env/private', () => ({ HUMAN_CONTROL_SECONDS: 8 }));
vi.mock('#lib/server/db/index.ts', () => ({ db: {} }));
vi.mock('#lib/server/activity.ts', () => ({
	record: async (input: unknown) => void records.push(input)
}));
vi.mock('#lib/server/machines.ts', () => ({
	getMachine: async () => ({ id: 'm1', name: 'Desk', slug: 'desk' })
}));
vi.mock('#lib/server/approvals.ts', () => ({
	createApproval: async (input: { review: { summary: string } }) => {
		approvals.push(input);
		return { id: `ap${approvals.length}`, summary: input.review.summary };
	}
}));
vi.mock('./control.ts', () => ({ markHumanInput: () => void humanInputs++ }));
vi.mock('./core.ts', () => ({
	daemonFor: () => ({
		status: {
			online: true,
			features,
			state: {
				tabs: [{ id: 't1', url: 'https://shop.example.com/cart', title: 'Cart', active: true }],
				activeTabId: 't1',
				viewport: { width: 1280, height: 800 }
			}
		},
		call: async (method: string, params: unknown) => {
			calls.push({ method, params });
			return answer(method, params);
		}
	})
}));

const { agentViewRequest, handleAgentView, takeAgentViewApproval } =
	await import('./agent-view.ts');

let viewer = 0;
const ctx = () => ({ viewerKey: `v${++viewer}`, userId: 'u1', machineId: 'm1' });

beforeEach(() => {
	records.length = 0;
	approvals.length = 0;
	calls.length = 0;
	features = ['scripts', 'view', 'debug'];
	answer = () => ({});
	humanInputs = 0;
});

describe('agent view requests', () => {
	test('only the agent’s element actions by ref, within limits', () => {
		const ok = (value: unknown) => agentViewRequest.safeParse(value).success;
		expect(ok({ kind: 'act', action: { kind: 'click', ref: 'e12' } })).toBe(true);
		expect(
			ok({ kind: 'act', action: { kind: 'type', ref: 'f1e3', text: 'x', submit: true } })
		).toBe(true);
		expect(ok({ kind: 'act', action: { kind: 'navigate', url: 'https://x.com', ref: 'e1' } })).toBe(
			false
		);
		expect(ok({ kind: 'act', action: { kind: 'press', key: 'Enter', ref: 'e1' } })).toBe(false);
		expect(ok({ kind: 'act', action: { kind: 'click', locator: [['locator', 'a']] } })).toBe(false);
		expect(ok({ kind: 'act', action: { kind: 'click', ref: 'a.b' } })).toBe(false);
		expect(ok({ kind: 'act', action: { kind: 'type', ref: 'e1', text: 'x'.repeat(5001) } })).toBe(
			false
		);
		expect(ok({ kind: 'view', page: 0 })).toBe(false);
		expect(ok({ kind: 'inspect', x: 1.2, y: 0.5 })).toBe(false);
		expect(ok({ kind: 'box', ref: 'e1', tabId: 'x1' })).toBe(false);
	});
});

describe('agent view handling', () => {
	test('an older daemon gets "update the daemon"', async () => {
		features = ['scripts', 'view'];
		await expect(handleAgentView(ctx(), { kind: 'view' })).rejects.toMatchObject({
			code: 'UPDATE'
		});
		expect(calls).toEqual([]);
	});

	test('looking is not human control; acting and scrolling are', async () => {
		const c = ctx();
		await handleAgentView(c, { kind: 'view' });
		await handleAgentView(c, { kind: 'view', find: 'pay' });
		await handleAgentView(c, { kind: 'box', ref: 'e1' });
		await handleAgentView(c, { kind: 'inspect', x: 0.5, y: 0.5 });
		await handleAgentView(c, { kind: 'last' });
		expect(humanInputs).toBe(0);
		await handleAgentView(c, { kind: 'view', page: 2 });
		await handleAgentView(c, { kind: 'box', ref: 'e1', reveal: true });
		answer = () => ({ status: 'done', page: null });
		await handleAgentView(c, { kind: 'act', action: { kind: 'click', ref: 'e1' } });
		expect(humanInputs).toBe(3);
		expect(calls.map((call) => call.method)).toEqual([
			'debug.view',
			'debug.view',
			'debug.box',
			'debug.inspect',
			'debug.last',
			'debug.view',
			'debug.box',
			'debug.act'
		]);
		expect(calls[1]?.params).toEqual({ tabId: undefined, find: 'pay' });
	});

	test('a parked action becomes an approval; the panel gets no screenshot', async () => {
		answer = () => ({
			status: 'needs_approval',
			pendingId: 'p1',
			review: {
				summary: 'Click "Pay" on shop.example.com',
				reasons: ['Looks like a payment.'],
				url: 'https://shop.example.com/cart',
				host: 'shop.example.com',
				element: null,
				screenshot: 'BASE64',
				box: null
			}
		});
		const result = await handleAgentView(ctx(), {
			kind: 'act',
			action: { kind: 'click', ref: 'e6' }
		});
		expect(result).toMatchObject({ status: 'needs_approval', approvalId: 'ap1' });
		expect(JSON.stringify(result)).not.toContain('BASE64');
		expect(approvals[0]).toMatchObject({ pendingId: 'p1', clientName: 'Agent view', intent: null });
		expect(takeAgentViewApproval('ap1')).toBe(true);
		expect(takeAgentViewApproval('ap1')).toBe(false);
	});

	test('activity records the owner via the agent view, never the typed text', async () => {
		answer = () => ({ status: 'done', page: { url: 'https://shop.example.com/next' } });
		await handleAgentView(ctx(), {
			kind: 'act',
			action: { kind: 'type', ref: 'e7', text: 'Via Roma 1', submit: true }
		});
		answer = () => ({ status: 'blocked', reason: 'Passwords are typed by the owner.' });
		await handleAgentView(ctx(), {
			kind: 'act',
			action: { kind: 'type', ref: 'e8', text: 'hunter2' }
		});
		expect(records).toEqual([
			expect.objectContaining({
				kind: 'viewer',
				action: 'agent view',
				clientName: 'Agent view',
				detail: 'Type into e7 + Enter on shop.example.com',
				outcome: 'ok'
			}),
			expect.objectContaining({ detail: 'Type into e8 on shop.example.com', outcome: 'blocked' })
		]);
		expect(JSON.stringify(records)).not.toMatch(/Roma|hunter2/);
	});

	test('each viewer is rate limited', async () => {
		const c = ctx();
		for (let i = 0; i < 20; i++) await handleAgentView(c, { kind: 'inspect', x: 0, y: 0 });
		await expect(handleAgentView(c, { kind: 'inspect', x: 0, y: 0 })).rejects.toMatchObject({
			code: 'BUSY'
		});
		// Another viewer is not affected
		await expect(handleAgentView(ctx(), { kind: 'inspect', x: 0, y: 0 })).resolves.toBeDefined();
	});

	test('daemon errors keep their code (STALE_REF)', async () => {
		const { DaemonError } = await import('./daemon.ts');
		answer = () => {
			throw new DaemonError('STALE_REF', 'Element e9 is not on the page any more.');
		};
		await expect(
			handleAgentView(ctx(), { kind: 'act', action: { kind: 'click', ref: 'e9' } })
		).rejects.toMatchObject({ code: 'STALE_REF' });
		expect(records[0]).toMatchObject({ outcome: 'error', detail: 'Click e9 on shop.example.com' });
	});
});
