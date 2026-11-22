import type { PageView } from 'protocol';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { AgentViewSession } from './agent-view.svelte.ts';
import { AgentViewFailure } from './client.ts';
import type { AgentViewRequest } from './types.ts';

const view = (patch: Partial<PageView> = {}): PageView => ({
	tabId: 't1',
	url: 'https://shop.example.com/',
	title: 'Shop',
	view: '[button "Do it" e5]\n[button "Pay" e6]',
	page: 1,
	more: { screens: 5, chars: 4000 },
	above: null,
	closedTabs: [],
	tabs: [],
	...patch
});

function setup(answer: (request: AgentViewRequest) => unknown) {
	const requests: AgentViewRequest[] = [];
	const session = new AgentViewSession(
		async (request) => {
			requests.push(request);
			return answer(request);
		},
		() => 't1'
	);
	return { session, requests };
}

describe('agent view session', () => {
	beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }));
	afterEach(() => vi.useRealTimers());

	test('opening reads the current view; nothing is read while closed', async () => {
		const { session, requests } = setup(() => view());
		session.pageChanged();
		await vi.advanceTimersByTimeAsync(5000);
		expect(requests).toEqual([]);
		session.setOpen(true);
		await vi.advanceTimersByTimeAsync(0);
		expect(requests).toEqual([{ kind: 'view', tabId: 't1' }]);
		expect(session.now?.text).toContain('[button "Do it" e5]');
		expect(session.now?.text).toContain('--- End of page view ---');
	});

	test('repaints are debounced until the page settles, with a longest wait', async () => {
		const { session, requests } = setup(() => view());
		session.setOpen(true);
		await vi.advanceTimersByTimeAsync(0);
		requests.length = 0;
		// A repaint every 300 ms for 6 s: one refresh at the 4 s cap, one after the last
		for (let at = 0; at < 6000; at += 300) {
			session.pageChanged();
			await vi.advanceTimersByTimeAsync(300);
		}
		await vi.advanceTimersByTimeAsync(1000);
		expect(requests.length).toBe(2);
	});

	test('a later chunk or a search is not replaced by the automatic refresh', async () => {
		const { session, requests } = setup((request) =>
			request.kind === 'view' && request.page ? view({ page: request.page }) : view()
		);
		session.setOpen(true);
		await vi.advanceTimersByTimeAsync(0);
		await session.next();
		expect(requests.at(-1)).toEqual({ kind: 'view', tabId: 't1', page: 2 });
		requests.length = 0;
		session.pageChanged();
		await vi.advanceTimersByTimeAsync(2000);
		expect(requests).toEqual([]);
	});

	test('one read at a time: requests made meanwhile collapse into one more', async () => {
		let release!: () => void;
		const { session, requests } = setup(
			() => new Promise((resolve) => (release = () => resolve(view())))
		);
		session.setOpen(true);
		void session.reload();
		void session.reload();
		void session.find('pay');
		expect(requests.length).toBe(1);
		release();
		await vi.advanceTimersByTimeAsync(0);
		await vi.advanceTimersByTimeAsync(0);
		expect(requests.length).toBe(2);
		expect(requests[1]).toEqual({ kind: 'view', tabId: 't1', find: 'pay' });
	});

	test('actions: done replaces the view, a parked one keeps its approval inline until decided', async () => {
		const { session } = setup((request) => {
			if (request.kind !== 'act') return view();
			if (request.action.ref === 'e5') return { status: 'done', page: view({ view: 'clicked!' }) };
			if (request.action.ref === 'e9')
				throw new AgentViewFailure('STALE_REF', 'Element e9 is gone.');
			return {
				status: 'needs_approval',
				approvalId: 'ap1',
				review: { summary: 'Click "Pay"', reasons: ['Looks like a payment.'] }
			};
		});
		session.setOpen(true);
		await session.act({ kind: 'click', ref: 'e5' });
		expect(session.now?.text).toContain('clicked!');
		await session.act({ kind: 'click', ref: 'e6' });
		await session.act({ kind: 'click', ref: 'e9' });
		expect(session.history.map((entry) => [entry.label, entry.outcome])).toEqual([
			['Click e9', 'STALE_REF'],
			['Click e6', 'needs approval'],
			['Click e5', 'done']
		]);
		expect(session.inlineApprovals).toEqual(['ap1']);
		session.approved({
			type: 'debug-approved',
			approvalId: 'ap1',
			status: 'done',
			result: { status: 'done', page: view({ view: 'paid' }) },
			error: null
		});
		expect(session.history[1]?.outcome).toBe('approved');
		expect(session.now?.text).toContain('paid');
		expect(session.inlineApprovals).toEqual([]);
	});

	test('an approval decided elsewhere leaves the panel', async () => {
		const { session } = setup(() => ({
			status: 'needs_approval',
			approvalId: 'ap2',
			review: { summary: 'Pay', reasons: [] }
		}));
		await session.act({ kind: 'click', ref: 'e6' });
		session.syncApprovals([]);
		expect(session.history[0]?.outcome).toBe('decided');
	});

	test('inspect: a ref in the view is selected; no ref says the agent cannot act on it', async () => {
		let hit: unknown = {
			ref: 'e6',
			tag: 'button',
			box: { x: 0.1, y: 0.1, width: 0.1, height: 0.05 }
		};
		const { session } = setup((request) => (request.kind === 'inspect' ? hit : view()));
		session.setOpen(true);
		await vi.advanceTimersByTimeAsync(0);
		await session.inspect(0.15, 0.12);
		expect(session.selected).toBe('e6');
		expect(session.highlight?.ref).toBe('e6');
		hit = { ref: 'e40', tag: 'a', box: null };
		await session.inspect(0.5, 0.9);
		expect(session.selected).toBeNull();
		expect(session.inspectNote).toContain('e40 is not in this chunk');
		hit = { ref: null, tag: 'div', box: { x: 0, y: 0, width: 1, height: 1 } };
		await session.inspect(0.5, 0.5);
		expect(session.inspectNote).toContain('<div> has no ref');
	});

	test('hover draws the ref’s box after a short delay, without revealing it', async () => {
		const { session, requests } = setup((request) =>
			request.kind === 'box' ? { box: { x: 0.2, y: 0.2, width: 0.1, height: 0.1 } } : view()
		);
		session.hover('e5');
		session.hover('e6');
		await vi.advanceTimersByTimeAsync(150);
		expect(requests).toEqual([{ kind: 'box', tabId: 't1', ref: 'e6', reveal: false }]);
		expect(session.highlight?.ref).toBe('e6');
		session.hover(null);
		expect(session.highlight).toBeNull();
		await session.select('e5', true);
		expect(requests.at(-1)).toEqual({ kind: 'box', tabId: 't1', ref: 'e5', reveal: true });
	});
});
