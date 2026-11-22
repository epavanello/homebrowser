/**
 * The agent view's state in the browser: what the panel shows (the current view or the last one
 * sent to the agent), the highlight drawn on the live canvas, inspect mode and the owner's last
 * actions. Views are computed only while the panel is open: on demand, when the active tab
 * navigates, and when the page settles (debounced, one request at a time).
 */
import type { ActResult, DebugAction, DebugInspect, DebugLast, PageView, ViewBox } from 'protocol';
import { pageText } from '#lib/core/page-text.ts';
import { describeAction, lineOfRef, outcomeLabel } from './agent-view.ts';
import { AgentViewFailure } from './client.ts';
import type {
	AgentViewActResult,
	AgentViewApproved,
	AgentViewRequest,
	LiveApproval
} from './types.ts';

/** Quiet time after the last repaint before the view is recomputed, and the longest wait */
const SETTLE_MS = 800;
const SETTLE_MAX_MS = 4000;
const HOVER_MS = 100;
const HISTORY = 6;

export type AgentViewTab = 'now' | 'last';

/** A view as shown: the page view and its text exactly as the agent gets it */
export type ShownView = { page: PageView; text: string; lines: string[]; note: string | null };

export type HistoryEntry = {
	id: number;
	label: string;
	/** `running`, `done`, `blocked`, `needs approval`, `approved`, `rejected`, or an error code */
	outcome: string;
	message: string | null;
	approvalId: string | null;
	review: { summary: string; reasons: string[] } | null;
};

export type Highlight = { box: ViewBox; ref: string | null };

const show = (page: PageView, note: string | null = null): ShownView => {
	const text = pageText(page, note ?? undefined);
	return { page, text, lines: text.split('\n'), note };
};

const failureOf = (cause: unknown) =>
	cause instanceof AgentViewFailure
		? { code: cause.code, message: cause.message }
		: { code: 'ERROR', message: cause instanceof Error ? cause.message : 'Something went wrong.' };

export class AgentViewSession {
	#request: (request: AgentViewRequest) => Promise<unknown>;
	#tabId: () => string | undefined;

	open = $state(false);
	tab = $state<AgentViewTab>('now');
	now = $state<ShownView | null>(null);
	last = $state<(DebugLast & { shown: ShownView | null }) | null>(null);
	loading = $state(false);
	error = $state<{ code: string; message: string } | null>(null);
	highlight = $state<Highlight | null>(null);
	inspecting = $state(false);
	/** The ref picked in the text (its line is marked and its actions shown) */
	selected = $state<string | null>(null);
	/** What inspect found, when it is not a line of the shown view */
	inspectNote = $state<string | null>(null);
	history = $state<HistoryEntry[]>([]);

	#nextEntry = 1;
	#busy = false;
	#again: (() => Promise<void>) | null = null;
	#settleTimer: ReturnType<typeof setTimeout> | undefined;
	#settleSince = 0;
	#hoverTimer: ReturnType<typeof setTimeout> | undefined;
	#hoverSeq = 0;

	constructor(
		request: (request: AgentViewRequest) => Promise<unknown>,
		tabId: () => string | undefined
	) {
		this.#request = request;
		this.#tabId = tabId;
	}

	/** The view the panel shows */
	get shown(): ShownView | null {
		return this.tab === 'now' ? this.now : (this.last?.shown ?? null);
	}

	/** Approvals asked from the panel and still shown in it (the live view hides their cards) */
	get inlineApprovals(): string[] {
		return this.history.flatMap((entry) =>
			entry.outcome === 'needs approval' && entry.approvalId ? [entry.approvalId] : []
		);
	}

	setOpen(open: boolean): void {
		this.open = open;
		if (!open) {
			this.inspecting = false;
			this.highlight = null;
			clearTimeout(this.#settleTimer);
			return;
		}
		void this.reload();
	}

	setTab(tab: AgentViewTab): void {
		this.tab = tab;
		this.selected = null;
		this.highlight = null;
		this.inspectNote = null;
		void this.reload();
	}

	setInspecting(on: boolean): void {
		this.inspecting = on;
		if (!on) this.inspectNote = null;
	}

	/** The panel's refresh: the current view from the scroll position, or the last sent */
	reload(): Promise<void> {
		return this.tab === 'now' ? this.#read({}) : this.#loadLast();
	}

	next(): Promise<void> {
		const page = this.now?.page;
		if (!page || page.find || !page.more) return Promise.resolve();
		return this.#read({ page: page.page + 1 });
	}

	find(query: string): Promise<void> {
		const trimmed = query.trim();
		return trimmed ? this.#read({ find: trimmed }) : this.#read({});
	}

	/**
	 * The page repainted or navigated. Once it settles, the current view is recomputed (only for
	 * the first chunk: a later chunk or a search stays until asked), or the last sent reloaded.
	 */
	pageChanged(): void {
		if (!this.open) return;
		const now = Date.now();
		if (!this.#settleTimer) this.#settleSince = now;
		clearTimeout(this.#settleTimer);
		const wait = Math.max(0, Math.min(SETTLE_MS, this.#settleSince + SETTLE_MAX_MS - now));
		this.#settleTimer = setTimeout(() => {
			this.#settleTimer = undefined;
			if (!this.open) return;
			if (this.tab === 'last') return void this.#loadLast();
			const page = this.now?.page;
			if (page && (page.find || page.page > 1)) return;
			void this.#read({}, true);
		}, wait);
	}

	/** One read at a time: a request made meanwhile runs once the current one ends */
	async #exclusive(task: () => Promise<void>): Promise<void> {
		if (this.#busy) {
			this.#again = task;
			return;
		}
		this.#busy = true;
		this.loading = true;
		try {
			await task();
		} finally {
			this.#busy = false;
			this.loading = false;
			const again = this.#again;
			this.#again = null;
			if (again) void this.#exclusive(again);
		}
	}

	#read(params: { page?: number; find?: string }, quiet = false): Promise<void> {
		return this.#exclusive(async () => {
			try {
				const page = (await this.#request({
					kind: 'view',
					tabId: this.#tabId(),
					...params
				})) as PageView;
				this.now = show(page);
				this.error = null;
				this.#keepSelection();
				if (!quiet) {
					this.highlight = null;
					this.inspectNote = null;
				} else this.#followHighlight();
			} catch (cause) {
				this.error = failureOf(cause);
			}
		});
	}

	#loadLast(): Promise<void> {
		return this.#exclusive(async () => {
			try {
				const last = (await this.#request({ kind: 'last', tabId: this.#tabId() })) as DebugLast;
				this.last = { ...last, shown: last.page ? show(last.page) : null };
				this.error = null;
				this.#keepSelection();
			} catch (cause) {
				this.error = failureOf(cause);
			}
		});
	}

	/**
	 * The page changed under the highlight: a ref still in the view gets its new box, anything
	 * else (an element without ref, a ref that left) is no longer drawn
	 */
	#followHighlight(): void {
		const ref = this.highlight?.ref;
		if (!this.highlight) return;
		if (ref && this.now && lineOfRef(this.now.lines, ref) >= 0) {
			void this.#box(ref, false, ++this.#hoverSeq);
		} else this.highlight = null;
	}

	/** A ref that left the view is no longer selected */
	#keepSelection(): void {
		const shown = this.shown;
		if (this.selected && (!shown || lineOfRef(shown.lines, this.selected) < 0)) {
			this.selected = null;
		}
	}

	// ─── Acting ────────────────────────────────────────────────────────────────────────

	/** The agent's action by ref; the result replaces the current view, as the agent's would */
	async act(action: DebugAction): Promise<void> {
		const entry: HistoryEntry = {
			id: this.#nextEntry++,
			label: describeAction(action),
			outcome: 'running',
			message: null,
			approvalId: null,
			review: null
		};
		this.history = [entry, ...this.history].slice(0, HISTORY);
		const update = (patch: Partial<HistoryEntry>) => {
			this.history = this.history.map((item) =>
				item.id === entry.id ? { ...item, ...patch } : item
			);
		};
		try {
			const result = (await this.#request({
				kind: 'act',
				tabId: this.#tabId(),
				action
			})) as AgentViewActResult;
			update({ outcome: outcomeLabel(result), ...this.#outcome(result) });
			if (result.status === 'done' && result.page) {
				this.tab = 'now';
				this.now = show(result.page, result.note ?? null);
				this.highlight = null;
				this.#keepSelection();
			}
		} catch (cause) {
			const failure = failureOf(cause);
			update({ outcome: failure.code, message: failure.message });
		}
	}

	#outcome(result: AgentViewActResult): Partial<HistoryEntry> {
		switch (result.status) {
			case 'done':
				return { message: result.note ?? null };
			case 'blocked':
				return { message: result.reason };
			case 'needs_approval':
				return {
					approvalId: result.approvalId,
					review: { summary: result.review.summary, reasons: result.review.reasons }
				};
		}
	}

	/** The outcome of an approval asked from the panel and decided on this viewer */
	approved(message: AgentViewApproved): void {
		const entry = this.history.find((item) => item.approvalId === message.approvalId);
		if (!entry) return;
		const result: ActResult | null = message.result;
		const outcome =
			message.status === 'rejected'
				? 'rejected'
				: message.error
					? 'failed'
					: result?.status === 'done'
						? 'approved'
						: (result?.status ?? message.status);
		this.history = this.history.map((item) =>
			item.id === entry.id ? { ...item, outcome, message: message.error } : item
		);
		if (result?.status === 'done' && result.page) {
			this.tab = 'now';
			this.now = show(result.page, result.note ?? null);
		}
	}

	/** Approvals decided elsewhere (the approvals page, another viewer) or expired */
	syncApprovals(pending: LiveApproval[]): void {
		const open = pending.map((approval) => approval.id);
		const gone = (item: HistoryEntry) =>
			item.outcome === 'needs approval' && !!item.approvalId && !open.includes(item.approvalId);
		if (!this.history.some(gone)) return;
		this.history = this.history.map((item) =>
			gone(item) ? { ...item, outcome: 'decided', message: 'Decided elsewhere, or expired.' } : item
		);
	}

	// ─── Text ↔ screen ─────────────────────────────────────────────────────────────────

	/** Hovering a ref: its box on the canvas (never scrolls the page) */
	hover(ref: string | null): void {
		clearTimeout(this.#hoverTimer);
		const seq = ++this.#hoverSeq;
		if (!ref) {
			if (!this.selected) this.highlight = null;
			return;
		}
		this.#hoverTimer = setTimeout(() => void this.#box(ref, false, seq), HOVER_MS);
	}

	/** Picks a ref in the text: its line is marked, its box drawn; `reveal` scrolls to it */
	select(ref: string | null, reveal = false): Promise<void> {
		this.selected = ref;
		this.inspectNote = null;
		if (!ref) {
			this.highlight = null;
			return Promise.resolve();
		}
		return this.#box(ref, reveal, ++this.#hoverSeq);
	}

	async #box(ref: string, reveal: boolean, seq: number): Promise<void> {
		try {
			const { box } = (await this.#request({
				kind: 'box',
				tabId: this.#tabId(),
				ref,
				reveal
			})) as { box: ViewBox | null };
			if (seq !== this.#hoverSeq) return;
			this.highlight = box ? { box, ref } : null;
		} catch (cause) {
			if (seq !== this.#hoverSeq) return;
			this.highlight = null;
			const failure = failureOf(cause);
			// A stale ref is worth saying; a busy hover is not
			if (failure.code !== 'BUSY') this.inspectNote = `${ref}: ${failure.message}`;
		}
	}

	/** Inspect mode: the element at a point of the frame → its line in the view */
	async inspect(x: number, y: number): Promise<void> {
		try {
			const hit = (await this.#request({
				kind: 'inspect',
				tabId: this.#tabId(),
				x,
				y
			})) as DebugInspect;
			this.highlight = hit.box ? { box: hit.box, ref: hit.ref } : null;
			const shown = this.shown;
			if (hit.ref && shown && lineOfRef(shown.lines, hit.ref) >= 0) {
				this.selected = hit.ref;
				this.inspectNote = null;
			} else if (hit.ref) {
				this.selected = null;
				this.inspectNote = `${hit.ref} is not in this chunk: try Find "${hit.ref}" or the next chunk.`;
			} else {
				this.selected = null;
				this.inspectNote = hit.tag
					? `Not in the view as an element: this <${hit.tag}> has no ref, so the agent cannot act on it (any text it shows may still be in the view).`
					: 'Nothing there.';
			}
		} catch (cause) {
			this.inspectNote = failureOf(cause).message;
		}
	}
}
