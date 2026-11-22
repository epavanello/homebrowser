import type { PageView } from 'protocol';
import { describe, expect, test } from 'vitest';
import {
	activityDetail,
	describeAction,
	lineOfRef,
	outcomeLabel,
	parseLine,
	takesControl,
	viewStats
} from './agent-view.ts';

const page = (patch: Partial<PageView> = {}): PageView => ({
	tabId: 't1',
	url: 'https://shop.example.com/cart',
	title: 'Cart',
	view: '',
	page: 1,
	more: null,
	above: null,
	closedTabs: [],
	tabs: [],
	...patch
});

const refs = (line: string) =>
	parseLine(line).flatMap((part) => ('ref' in part ? [[part.ref, part.target]] : []));

describe('agent view: refs in the view’s lines', () => {
	test('links, buttons, fields, selects and checkboxes get what the agent can do with them', () => {
		const line =
			'From [textbox "From" = "Milano" e1 required] Password [password "Password" e2] [select "" = "A" e3] options: A | B [ ] Newsletter e4 [button "Do it" e5] [Docs → example.com/docs f1e6]';
		expect(refs(line)).toEqual([
			['e1', { kind: 'field', secret: false }],
			['e2', { kind: 'field', secret: true }],
			['e3', { kind: 'select', options: ['A', 'B'] }],
			['e4', { kind: 'toggle', checked: false }],
			['e5', { kind: 'click' }],
			['f1e6', { kind: 'click' }]
		]);
		// The text around the refs is kept as it is
		expect(
			parseLine(line)
				.map((part) => part.text)
				.join('')
		).toBe(line);
	});

	test('checkbox lines after a list prefix, checked or not, with states', () => {
		expect(refs('- [x] Remember me e9 required')).toEqual([
			['e9', { kind: 'toggle', checked: true }]
		]);
		expect(refs('| [ ] Select row e10 |')).toEqual([['e10', { kind: 'toggle', checked: false }]]);
	});

	test('ref-looking words in plain text are not refs', () => {
		expect(refs('Model e30 has a range of 500 km, see e2e tests')).toEqual([]);
		expect(parseLine('Plain text')).toEqual([{ text: 'Plain text' }]);
		expect(parseLine('')).toEqual([{ text: '' }]);
	});

	test('select options: "+N" more and the next element on the line are left out', () => {
		expect(
			refs('[select "Country" = "Italy" e3] options: Italy | France | Spain +40 [button "Go" e4]')
		).toEqual([
			['e3', { kind: 'select', options: ['Italy', 'France', 'Spain'] }],
			['e4', { kind: 'click' }]
		]);
	});

	test('the line of a ref, or -1 when this chunk does not show it', () => {
		const lines = ['# Shop', '[button "Pay" e12]', '[Link → x.com f1e3]'];
		expect(lineOfRef(lines, 'e12')).toBe(1);
		expect(lineOfRef(lines, 'f1e3')).toBe(2);
		expect(lineOfRef(lines, 'e3')).toBe(-1);
		expect(lineOfRef(lines, 'e1')).toBe(-1);
	});
});

describe('agent view: header numbers', () => {
	test('chars, estimated tokens, chunk n/N and what is left', () => {
		const text = 'x'.repeat(1001);
		expect(viewStats(page({ more: { screens: 6, chars: 5120 } }), text)).toEqual({
			chars: 1001,
			tokens: 251,
			chunk: '1/~3',
			more: '~6 screens (~5,120 chars) below'
		});
		expect(viewStats(page({ page: 3 }), 'abc')).toMatchObject({ chunk: '3/3', more: null });
		expect(viewStats(page({ page: 0, find: { query: 'x', matches: 2, shown: 2 } }), '').chunk).toBe(
			'find'
		);
		expect(viewStats(page({ more: { screens: 1, chars: 10 } }), '').more).toBe(
			'~1 screen (~10 chars) below'
		);
		expect(viewStats(page({ more: { screens: 1, chars: 0 } }), '').more).toBe(
			'may load more below'
		);
	});
});

describe('agent view: control and activity', () => {
	test('acting and scrolling take the wheel; looking does not', () => {
		expect(takesControl({ kind: 'act', action: { kind: 'click', ref: 'e1' } })).toBe(true);
		expect(takesControl({ kind: 'view', page: 2 })).toBe(true);
		expect(takesControl({ kind: 'box', ref: 'e1', reveal: true })).toBe(true);
		expect(takesControl({ kind: 'view' })).toBe(false);
		expect(takesControl({ kind: 'view', find: 'price' })).toBe(false);
		expect(takesControl({ kind: 'last' })).toBe(false);
		expect(takesControl({ kind: 'box', ref: 'e1' })).toBe(false);
		expect(takesControl({ kind: 'inspect', x: 0.5, y: 0.5 })).toBe(false);
	});

	test('activity lines name the ref and the host, never the typed text', () => {
		const typed = { kind: 'type', ref: 'e7', text: 'my secret address', submit: true } as const;
		expect(describeAction(typed)).toBe('Type into e7 + Enter');
		const detail = activityDetail(typed, 'https://shop.example.com/checkout?token=abc');
		expect(detail).toBe('Type into e7 + Enter on shop.example.com');
		expect(detail).not.toContain('secret');
		expect(activityDetail({ kind: 'select', ref: 'e3', values: ['B', 'C'] }, undefined)).toBe(
			'Choose 2 options in e3'
		);
		expect(activityDetail({ kind: 'click', ref: 'f1e2' }, 'not a url')).toBe('Click f1e2');
	});

	test('outcomes in the agent’s words', () => {
		expect(outcomeLabel({ status: 'done', page: null })).toBe('done');
		expect(outcomeLabel({ status: 'blocked', reason: 'x' })).toBe('blocked');
		expect(
			outcomeLabel({
				status: 'needs_approval',
				approvalId: 'a1',
				review: {
					summary: '',
					reasons: [],
					url: '',
					host: '',
					element: null,
					box: null
				}
			})
		).toBe('needs approval');
		expect(outcomeLabel({ status: 'error', code: 'STALE_REF' })).toBe('STALE_REF');
	});
});
