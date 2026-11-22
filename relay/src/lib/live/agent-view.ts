/**
 * The agent view's pure logic, shared by the relay (checks, limits, activity lines) and the
 * panel (refs in the view's lines, the header's numbers, labels of past actions). Nothing here
 * logs or keeps page content.
 */
import { VIEW_SCREENS, type DebugAction, type PageView } from 'protocol';
import type { AgentViewActResult, AgentViewRequest } from './types.ts';

/** `e12`, `f1e3`: the refs page views give */
export const REF_PATTERN = /^(?:f\d{1,4})?e\d{1,9}$/;

/** The name Activity and approvals show for what the owner did through the agent view */
export const AGENT_VIEW_CLIENT = 'Agent view';

// ─── Limits ─────────────────────────────────────────────────────────────────────────────────

/** Per viewer and per window: views are debounced in the panel, hover boxes are frequent */
export const AGENT_VIEW_LIMITS: Record<
	AgentViewRequest['kind'],
	{ limit: number; windowMs: number }
> = {
	view: { limit: 30, windowMs: 10_000 },
	last: { limit: 30, windowMs: 10_000 },
	box: { limit: 60, windowMs: 10_000 },
	inspect: { limit: 20, windowMs: 10_000 },
	act: { limit: 10, windowMs: 10_000 }
};

/**
 * Whether a request is the owner taking the wheel (the agent pauses, as for live-view input):
 * actions, and reads that scroll the real page (a later chunk, revealing an element). Looking
 * (the current view, a search, the last view sent, hover boxes, inspect) is not.
 */
export function takesControl(request: AgentViewRequest): boolean {
	if (request.kind === 'act') return true;
	if (request.kind === 'view') return request.page !== undefined && !request.find;
	if (request.kind === 'box') return request.reveal === true;
	return false;
}

// ─── Labels (never the typed text or the page's content) ───────────────────────────────────

/** `Click e12`, `Type into e7 + Enter`, `Choose 2 options in e3`: refs and kinds only */
export function describeAction(action: DebugAction): string {
	switch (action.kind) {
		case 'click':
			return `Click ${action.ref}`;
		case 'type':
			return `Type into ${action.ref}${action.submit ? ' + Enter' : ''}`;
		case 'select':
			return `Choose ${action.values.length} option${action.values.length === 1 ? '' : 's'} in ${action.ref}`;
	}
}

/** One word for an outcome, as the agent would be told */
export function outcomeLabel(result: AgentViewActResult | { status: 'error'; code: string }) {
	switch (result.status) {
		case 'done':
			return 'done';
		case 'blocked':
			return 'blocked';
		case 'needs_approval':
			return 'needs approval';
		case 'error':
			return result.code;
	}
}

const hostOf = (url: string | undefined) => {
	try {
		return url ? new URL(url).host : '';
	} catch {
		return '';
	}
};

/** The Activity line of an agent-view action: what and where, never the text or page content */
export function activityDetail(action: DebugAction, url: string | undefined): string {
	const host = hostOf(url);
	return `${describeAction(action)}${host ? ` on ${host}` : ''}`;
}

// ─── The view's numbers ────────────────────────────────────────────────────────────────────

export type ViewStats = {
	chars: number;
	/** chars / 4, an estimate */
	tokens: number;
	/** `1/3`, `~2/5` (estimated from what is left), `find`; null for nothing */
	chunk: string;
	/** `~3 screens (~5,120 chars) below`, or null at the end */
	more: string | null;
};

export function viewStats(page: PageView, text: string): ViewStats {
	const chars = text.length;
	const number = new Intl.NumberFormat('en-US');
	let chunk: string;
	if (page.find) chunk = 'find';
	else if (!page.more) chunk = `${page.page}/${page.page}`;
	else
		chunk = `${page.page}/~${page.page + Math.max(1, Math.ceil(page.more.screens / VIEW_SCREENS))}`;
	return {
		chars,
		tokens: Math.ceil(chars / 4),
		chunk,
		more: page.more
			? page.more.chars === 0
				? 'may load more below'
				: `~${page.more.screens} screen${page.more.screens === 1 ? '' : 's'} (~${number.format(page.more.chars)} chars) below`
			: null
	};
}

// ─── Refs in the view's lines ──────────────────────────────────────────────────────────────

/** What a ref is, judging by how the view shows it: what the panel offers to do with it */
export type RefKind =
	| { kind: 'click' }
	| { kind: 'toggle'; checked: boolean }
	| { kind: 'field'; secret: boolean }
	| { kind: 'select'; options: string[] };

export type LinePart = { text: string } | { text: string; ref: string; target: RefKind };

/** Field kinds the view writes as `[kind "label" …]` */
const FIELD_KINDS = new Set([
	'textbox',
	'search',
	'combobox',
	'textarea',
	'email',
	'password',
	'tel',
	'number',
	'date',
	'time',
	'url',
	'datetime-local',
	'month'
]);

/** Refs follow a space and end the token: `[button "Go" e5]`, `[x] Remember me e9 required` */
const REF_IN_LINE = /(?<= )((?:f\d{1,4})?e\d{1,9})(?=$|[\s\]])/g;

/** A checkbox before the ref, with no other bracket in between: `[x] Remember me e9` */
const CHECK_BEFORE = /\[([ x])\] [^[\]]*$/;

/** How the ref at `index` is shown: inside `[kind …]`, after a checkbox, or in plain text */
function kindAt(line: string, index: number): RefKind | null {
	const before = line.slice(0, index);
	const open = before.lastIndexOf('[');
	if (open >= 0 && before.indexOf(']', open) < 0) {
		const head = /^\[([a-z-]+)[\s\]]/.exec(line.slice(open))?.[1] ?? '';
		if (head === 'select') {
			// Up to the next element on the line: options rarely hold a bracket
			const options = /\] options: ([^[]*)/.exec(line.slice(open))?.[1] ?? '';
			return {
				kind: 'select',
				options: options
					.trim()
					.replace(/ \+\d+$/, '')
					.split(' | ')
					.map((option) => option.trim())
					.filter(Boolean)
			};
		}
		if (FIELD_KINDS.has(head)) return { kind: 'field', secret: head === 'password' };
		return { kind: 'click' };
	}
	const check = CHECK_BEFORE.exec(before);
	if (check) return { kind: 'toggle', checked: check[1] === 'x' };
	return null;
}

/**
 * A line of the view cut into text and refs, each ref with what the panel can do with it.
 * Ref-looking words in plain text are refs only inside `[…]` or right after a checkbox.
 */
export function parseLine(line: string): LinePart[] {
	const parts: LinePart[] = [];
	let last = 0;
	for (const match of line.matchAll(REF_IN_LINE)) {
		const index = match.index;
		const ref = match[1]!;
		const target = kindAt(line, index);
		if (!target) continue;
		if (index > last) parts.push({ text: line.slice(last, index) });
		parts.push({ text: ref, ref, target });
		last = index + ref.length;
	}
	if (last < line.length || parts.length === 0) parts.push({ text: line.slice(last) });
	return parts;
}

/** The index of the first line that shows `ref`, or -1 (not in this view) */
export function lineOfRef(lines: string[], ref: string): number {
	const pattern = new RegExp(`(?<= )${ref}(?=$|[\\s\\]])`);
	return lines.findIndex((line) => pattern.test(line));
}
