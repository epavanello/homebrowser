/**
 * Page views of the browser's tabs, on the daemon's side of `view.ts`: each frame's extraction
 * (its state, and so its refs, kept for the life of the document), iframes inlined in place,
 * secrets redacted, then ordering and chunking (`chunkView`: screen by screen from a reader's
 * position, pinned bars once, nothing lost between chunks) and search (`findInView`).
 *
 * - Refs live in a state object of each frame's isolated world, reached through a handle the
 *   daemon holds: the DOM is never marked (ref marks on a screenshot exist only for the moment
 *   of the screenshot).
 * - Two readers keep a reading position each: the agent, and the owner's agent view on the live
 *   page (`debug`), so the owner looking never moves where the agent is reading. Both share the
 *   refs: a view taken for either keeps every ref given before valid. One extraction or ref
 *   lookup at a time per tab (`Lock`): a view computed while an action resolves its ref must not
 *   replace the state handle under it.
 */
import type { ElementHandle, Frame, JSHandle, Page } from 'patchright';
import { VIEW_MAX_CHARS, VIEW_SCREENS, type DebugInspect, type ViewBox } from 'protocol';
import { RpcFailure } from './errors.ts';
import { frameIsPayment, redact, secretValues, SENSITIVE_SELECTOR } from './secrets.ts';
import { extractInPage, type Extracted, type ViewState } from './view.ts';

const MAX_FRAMES = 20;
const MAX_FRAME_DEPTH = 3;
const EXTRACT_TIMEOUT_MS = 15_000;
const FRAME_TIMEOUT_MS = 5_000;
/** After scrolling to a chunk, lazy content gets this long to appear */
const SCROLL_SETTLE_MS = 600;
/** Lines of context around each `find` match */
const FIND_CONTEXT = 1;

// ─── Chunks and search (pure) ───────────────────────────────────────────────────────────────

/**
 * A line of the whole page's view, frames inlined and secrets redacted. `block`: the top of the
 * block it belongs to when higher than the line (a card, a comment). Pinned lines (on screen
 * whatever the scroll) are in a bar at the top of the screen, or `bottom` (a buy bar), or at a
 * `side` (a stuck sidebar, an app's menu).
 */
export type ViewLine = {
	t: string;
	y: number;
	block?: number;
	pinned?: boolean;
	bottom?: boolean;
	side?: boolean;
	dialog?: boolean;
};

export type Chunk = {
	text: string;
	/** Where the next chunk starts (document px) */
	end: number;
	more: { screens: number; chars: number } | null;
	above: { screens: number; chars: number } | null;
};

const size = (lines: ViewLine[]) => lines.reduce((total, line) => total + line.t.length + 1, 0);
const FOLD = '--- fold ---';

/**
 * The lines whose block starts within `screens` viewport heights from `start`, cut to
 * `maxChars` between blocks (whatever does not fit starts the next chunk, so nothing is
 * skipped). The modal dialog always comes first; pinned lines (fixed headers and bars, stuck
 * sticky panels: on screen now) only in the first chunk, so they are not repeated in every
 * chunk: a bar at the top first, one at the bottom right before the fold, side panels in page
 * order with the first screen.
 *
 * Lines come screen by screen, in page order within each screen: a right column visible on
 * the first screen comes before the fold, not after everything on the left. A line's screen is
 * that of its block's top, so a card or a comment crossing a screen line stays whole instead of
 * being torn around the other column. `--- fold ---` marks the end of the screen at `start`.
 * `loads`: the page loads more when scrolled (a feed), so the end of its lines is not the end.
 */
export function chunkView(
	lines: ViewLine[],
	options: {
		start: number;
		vh: number;
		screens?: number;
		maxChars?: number;
		first: boolean;
		loads?: boolean;
	}
): Chunk {
	const { start, first } = options;
	const vh = options.vh > 0 ? options.vh : 800;
	const maxChars = options.maxChars ?? VIEW_MAX_CHARS;
	let end = start + (options.screens ?? VIEW_SCREENS) * vh;
	// Blocks too big for one chunk are cut by line (keys must not depend on `start`, or chunks
	// would skip or repeat lines)
	const blockSize = new Map<number, number>();
	for (const line of lines) {
		if (line.block !== undefined)
			blockSize.set(line.block, (blockSize.get(line.block) ?? 0) + line.t.length + 1);
	}
	/** Where a line belongs; on the first chunk, a block begun above shows its visible rest */
	const key = (line: ViewLine) => {
		const top =
			line.block !== undefined && (blockSize.get(line.block) ?? 0) <= maxChars / 2
				? line.block
				: line.y;
		return first && top < start && line.y >= start ? start : top;
	};
	const dialog = lines.filter((line) => line.dialog);
	const flowing = lines.filter((line) => !line.dialog && !line.pinned);
	const inRange = (line: ViewLine) => key(line) >= start && key(line) < end;
	// On screen at `start` (the view drops what is not; this is a guard against a stale capture)
	const pinned = first
		? lines.filter(
				(line) => !line.dialog && line.pinned && line.y >= start - vh && line.y < start + 2 * vh
			)
		: [];
	const budget = maxChars - size(dialog) - size(pinned) - FOLD.length - 1;
	if (size(flowing.filter(inRange)) > budget) {
		// Fill by position: the first block that does not fit moves the chunk's end up to it
		const byKey = new Map<number, number>();
		for (const line of flowing.filter(inRange))
			byKey.set(key(line), (byKey.get(key(line)) ?? 0) + line.t.length + 1);
		let used = 0;
		for (const [index, top] of [...byKey.keys()].sort((a, b) => a - b).entries()) {
			used += byKey.get(top)!;
			if (used > budget && index > 0) {
				end = top;
				break;
			}
		}
	}
	const screen = (line: ViewLine) => Math.max(0, Math.floor((key(line) - start) / vh));
	const body = lines
		.map((line, index) => ({ line, index }))
		.filter(({ line }) =>
			line.pinned ? pinned.includes(line) && line.side : !line.dialog && inRange(line)
		)
		.map((entry) => ({ ...entry, screen: entry.line.pinned ? 0 : screen(entry.line) }))
		.sort((a, b) => a.screen - b.screen || a.index - b.index);
	const shown = [
		...dialog.map((line) => line.t),
		...pinned.filter((line) => !line.bottom && !line.side).map((line) => line.t)
	];
	const bottom = pinned.filter((line) => line.bottom).map((line) => line.t);
	let folded = false;
	for (const { line, screen: at } of body) {
		if (!folded && at > 0) {
			folded = true;
			shown.push(...bottom, FOLD);
		}
		shown.push(line.t);
	}
	if (!folded) shown.push(...bottom);
	let text = shown.join('\n');
	if (text.length > maxChars) text = text.slice(0, maxChars - 1) + '…';
	const left = (list: ViewLine[], from: number, to: number) => {
		if (list.length === 0) return null;
		const tops = list.map((line) => line.y);
		const span = Math.max(to, ...tops) - Math.min(from, ...tops);
		return { screens: Math.max(1, Math.ceil(span / vh)), chars: size(list) };
	};
	const below = flowing.filter((line) => key(line) >= end);
	const aboveLines = first && start > 0 ? flowing.filter((line) => line.y < start) : [];
	return {
		text,
		end,
		more: below.length
			? left(below, end, Math.max(...below.map((line) => line.y)) + 1)
			: options.loads
				? { screens: 1, chars: 0 }
				: null,
		above: aboveLines.length ? left(aboveLines, 0, start) : null
	};
}

/**
 * Runs of the same link (a gallery's 13 thumbnails all named "Bambu Lab X2D"), in a line or on
 * consecutive lines, become the first one with a count: `[Bambu Lab X2D e866] ×13`.
 */
export function collapseRepeats(lines: ViewLine[]): ViewLine[] {
	// Links only: `[name eN]`, `[name → url eN]`, not `[button "…" eN]` and other controls
	const inline = (t: string) =>
		t.replace(
			/\[(?!\w+ ")([^[\]]+?) ((?:f\d+)?e\d+)\](?: \[\1 (?:f\d+)?e\d+\])+/g,
			(run: string, name: string, ref: string) => `[${name} ${ref}] ×${run.split('] [').length}`
		);
	// Alone on its line, or as a list item (thumbnails in a list)
	const alone = /^((?:- )?\[(?!\w+ ")[^[\]]+?) (?:f\d+)?e\d+\](?: ×(\d+))?$/;
	const out: ViewLine[] = [];
	let run: { name: string; first: string; count: number; at: number } | null = null;
	for (const line of lines) {
		const t = inline(line.t);
		const match = alone.exec(t);
		const prev = out.at(-1);
		if (
			match &&
			run &&
			run.at === out.length - 1 &&
			run.name === match[1] &&
			!!prev?.pinned === !!line.pinned &&
			!!prev?.dialog === !!line.dialog
		) {
			run.count += Number(match[2] ?? 1);
			prev!.t = `${run.first} ×${run.count}`;
			continue;
		}
		out.push({ ...line, t });
		run = match
			? {
					name: match[1]!,
					first: t.replace(/ ×\d+$/, ''),
					count: Number(match[2] ?? 1),
					at: out.length - 1
				}
			: null;
	}
	return out;
}

const fold = (text: string) =>
	text
		.toLowerCase()
		.normalize('NFD')
		.replace(/[\u0300-\u036f]/g, '');

/**
 * The lines of the whole view that match `query` (the phrase, else every word of it), each with
 * a line of context, groups separated by `…`, cut to `maxChars`. Case and accents are ignored.
 */
export function findInView(
	lines: string[],
	query: string,
	maxChars = VIEW_MAX_CHARS
): { text: string; matches: number; shown: number } {
	const folded = lines.map(fold);
	const phrase = fold(query.trim());
	const words = phrase.split(/\s+/).filter((word) => word.length > 1);
	let hits = folded.flatMap((line, index) => (phrase && line.includes(phrase) ? [index] : []));
	if (hits.length === 0 && words.length > 1) {
		hits = folded.flatMap((line, index) =>
			words.every((word) => line.includes(word)) ? [index] : []
		);
	}
	const parts: string[] = [];
	let used = 0;
	let shown = 0;
	let last = -1;
	for (const hit of hits) {
		const from = Math.max(hit - FIND_CONTEXT, last + 1);
		const to = Math.min(hit + FIND_CONTEXT, lines.length - 1);
		const piece = lines.slice(from, to + 1);
		const cost = piece.reduce((total, line) => total + line.length + 1, 0) + 2;
		if (used + cost > maxChars && shown > 0) break;
		if (last >= 0 && from > last + 1) parts.push('…');
		parts.push(...piece.map((line) => (line.length > maxChars ? line.slice(0, maxChars) : line)));
		used += cost;
		shown++;
		last = to;
	}
	return { text: parts.join('\n'), matches: hits.length, shown };
}

/** The refs a view's text gives (`e12`, `f1e3`), in order, once each */
export function refsIn(text: string): string[] {
	const found = text.matchAll(/(?:^|\s)((?:f\d+)?e\d+)(?=[\s\]]|$)/gm);
	return [...new Set([...found].map((match) => match[1]!))];
}

// ─── The daemon's side ──────────────────────────────────────────────────────────────────────

/** A ref's box on the main frame's viewport, CSS px */
export type Mark = { ref: string; x: number; y: number; width: number; height: number };

type FrameEntry = { frame: Frame; state: JSHandle<ViewState> };

/** Where a reader is in a tab: chunk `n` starts at `starts[n - 1]` (document px) */
type Reading = { doc: string; starts: number[]; last: number };

/** Who reads: the agent, or the owner through the agent view (a position of its own) */
export type Reader = 'agent' | 'debug';

/** Runs tasks one at a time, in order; a failed task does not stop the next */
export class Lock {
	#tail: Promise<unknown> = Promise.resolve();

	run<T>(task: () => Promise<T>): Promise<T> {
		const next = this.#tail.then(task, task);
		this.#tail = next.catch(() => {});
		return next;
	}
}

type TabViews = {
	/** 0 = the page, then iframes by the number in their refs (`f1`) */
	frames: Map<number, FrameEntry>;
	numbers: WeakMap<Frame, number>;
	nextFrame: number;
	/** Highest ref number given in each frame: a new document continues after it */
	high: Map<number, number>;
	/** Documents seen in the page's main frame (a new state = a new document) */
	documents: number;
	readings: Record<Reader, Reading | null>;
	/** Extractions and ref lookups of this tab, one at a time */
	lock: Lock;
};

/** The whole page's view at one moment */
export type Capture = {
	lines: ViewLine[];
	vh: number;
	vw: number;
	scrollY: number;
	box: { x: number; y: number };
	/** The page loads more when scrolled (a feed) */
	loads: boolean;
	/** Changes when the tab shows another document */
	doc: string;
};

export type ViewResult = {
	view: string;
	page: number;
	more: Chunk['more'];
	above: Chunk['above'];
	find?: { query: string; matches: number; shown: number };
};

const stale = (ref: string) =>
	new RpcFailure(
		'STALE_REF',
		`Element ${ref} is not on the page any more (or is from an earlier page view). Take a new view (browser_snapshot) and use a ref from it.`
	);

const timeout = <T>(promise: Promise<T>, ms: number, what: string): Promise<T> =>
	new Promise((resolve, reject) => {
		const timer = setTimeout(
			() => reject(new RpcFailure('TIMEOUT', `The page did not answer (${what}).`)),
			ms
		);
		promise.then(
			(value) => {
				clearTimeout(timer);
				resolve(value);
			},
			(cause) => {
				clearTimeout(timer);
				reject(cause);
			}
		);
	});

export class PageViews {
	#tabs = new WeakMap<Page, TabViews>();
	#paymentHosts: string[];

	constructor(extraPaymentHosts: string[] = []) {
		this.#paymentHosts = extraPaymentHosts;
	}

	#tab(page: Page): TabViews {
		let tab = this.#tabs.get(page);
		if (!tab) {
			tab = {
				frames: new Map(),
				numbers: new WeakMap(),
				nextFrame: 1,
				high: new Map(),
				documents: 0,
				readings: { agent: null, debug: null },
				lock: new Lock()
			};
			this.#tabs.set(page, tab);
		}
		return tab;
	}

	#exclusive<T>(page: Page, task: () => Promise<T>): Promise<T> {
		return this.#tab(page).lock.run(task);
	}

	/** The view from the current scroll position; it becomes the reader's position */
	current(page: Page, reader: Reader = 'agent'): Promise<ViewResult> {
		return this.#exclusive(page, () => this.#current(page, reader));
	}

	async #current(page: Page, reader: Reader): Promise<ViewResult> {
		const capture = await this.#capture(page);
		const chunk = chunkView(capture.lines, {
			start: capture.scrollY,
			vh: capture.vh,
			first: true,
			loads: capture.loads
		});
		this.#tab(page).readings[reader] = {
			doc: capture.doc,
			starts: chunk.more ? [capture.scrollY, chunk.end] : [capture.scrollY],
			last: 1
		};
		return { view: chunk.text, page: 1, more: chunk.more, above: chunk.above };
	}

	/**
	 * Chunk `n` from the reader's position (default: the one after the last read). The real page
	 * scrolls there first, like a person would, so lazy and infinite content loads.
	 */
	chunk(page: Page, n?: number, reader: Reader = 'agent'): Promise<ViewResult> {
		return this.#exclusive(page, () => this.#chunk(page, n, reader));
	}

	async #chunk(page: Page, n: number | undefined, reader: Reader): Promise<ViewResult> {
		const tab = this.#tab(page);
		let capture = await this.#capture(page);
		let reading = tab.readings[reader];
		if (!reading || reading.doc !== capture.doc) {
			// Another document: read it from where it is scrolled now
			reading = { doc: capture.doc, starts: [capture.scrollY], last: 0 };
			tab.readings[reader] = reading;
		}
		const wanted = Math.max(1, Math.floor(n ?? reading.last + 1));
		// Chunk boundaries up to the one wanted, from what is on the page now
		while (reading.starts.length < wanted) {
			const k = reading.starts.length;
			const step = chunkView(capture.lines, {
				start: reading.starts[k - 1]!,
				vh: capture.vh,
				first: k === 1,
				loads: capture.loads
			});
			if (!step.more) break;
			reading.starts.push(step.end);
		}
		// Past the end: nothing to show (the relay says so)
		if (wanted > reading.starts.length) return { view: '', page: wanted, more: null, above: null };
		const start = reading.starts[wanted - 1]!;
		if (Math.abs(start - capture.scrollY) > 1) {
			await this.#scrollTo(page, start, capture);
			capture = await this.#capture(page);
			if (capture.doc !== reading.doc) return this.#current(page, reader);
		}
		const result = chunkView(capture.lines, {
			start,
			vh: capture.vh,
			first: wanted === 1,
			loads: capture.loads
		});
		reading.starts.length = wanted;
		if (result.more) reading.starts.push(result.end);
		reading.last = wanted;
		return { view: result.text, page: wanted, more: result.more, above: result.above };
	}

	/** Matching lines of the whole page's view, with their refs; the reading positions stay */
	find(page: Page, query: string): Promise<ViewResult> {
		return this.#exclusive(page, () => this.#find(page, query));
	}

	async #find(page: Page, query: string): Promise<ViewResult> {
		const capture = await this.#capture(page);
		const found = findInView(
			capture.lines.map((line) => line.t),
			query
		);
		return {
			view: found.text,
			page: 0,
			more: null,
			above: null,
			find: { query, matches: found.matches, shown: found.shown }
		};
	}

	/**
	 * By mouse wheel over the middle of the page's scroller, as a person scrolls. When the wheel
	 * moves nothing (an overlay such as a cookie banner under the pointer), the scroller is
	 * scrolled directly.
	 */
	async #scrollTo(page: Page, y: number, capture: Capture): Promise<void> {
		const state = this.#tab(page).frames.get(0)?.state;
		const position = () =>
			state
				? state.evaluate((s) => (s.scroller ? s.scroller.scrollTop : scrollY)).catch(() => null)
				: Promise.resolve(null);
		await page.mouse.move(capture.box.x, capture.box.y);
		await page.mouse.wheel(0, y - capture.scrollY);
		await page.waitForTimeout(SCROLL_SETTLE_MS);
		const now = await position();
		if (state && now !== null && Math.abs(now - capture.scrollY) < 2) {
			await state
				.evaluate((s, to) => {
					if (s.scroller) s.scroller.scrollTop = to;
					else scrollTo(scrollX, to);
				}, y)
				.catch(() => {});
			await page.waitForTimeout(SCROLL_SETTLE_MS);
		}
		await page.waitForLoadState('domcontentloaded', { timeout: 5000 }).catch(() => {});
	}

	/** The whole page's view now: every frame, secrets redacted */
	capture(page: Page): Promise<Capture> {
		return this.#exclusive(page, () => this.#capture(page));
	}

	async #capture(page: Page): Promise<Capture> {
		const tab = this.#tab(page);
		for (const [number, entry] of tab.frames) {
			if (entry.frame.isDetached()) tab.frames.delete(number);
		}
		const secrets = await secretValues(page, this.#paymentHosts);
		const main = page.mainFrame();
		const top = await timeout(this.#frame(tab, main, 0), EXTRACT_TIMEOUT_MS, 'page view');
		if (top.fresh) tab.documents++;
		const lines = await this.#inline(tab, main, 0, top, 0, { frames: MAX_FRAMES });
		return {
			lines: collapseRepeats(lines.map((line) => ({ ...line, t: redact(line.t, secrets) }))),
			vh: top.vh,
			vw: top.vw,
			scrollY: top.scrollY,
			box: top.box,
			loads: !!top.loads,
			doc: `${tab.documents}|${main.url()}`
		};
	}

	/** One frame's extraction, reusing its state while the document lives */
	async #frame(
		tab: TabViews,
		frame: Frame,
		number: number
	): Promise<Extracted & { fresh: boolean }> {
		const entry = tab.frames.get(number);
		const prefix = number === 0 ? '' : `f${number}`;
		const arg = (prev: JSHandle<ViewState> | null): unknown => ({
			prev,
			base: tab.high.get(number) ?? 0,
			prefix,
			secret: SENSITIVE_SELECTOR,
			allSecret: frameIsPayment(frame.url(), this.#paymentHosts)
		});
		let state: JSHandle<ViewState>;
		let fresh = false;
		try {
			if (!entry || entry.frame !== frame) throw new Error('no state');
			state = await frame.evaluateHandle(extractInPage, arg(entry.state));
		} catch {
			// A new document (or the first view): a fresh state, numbering after the old one
			fresh = true;
			state = await frame.evaluateHandle(extractInPage, arg(null));
		}
		if (entry && entry.state !== state) void entry.state.dispose().catch(() => {});
		tab.frames.set(number, { frame, state });
		const out = await state.evaluate((s) => {
			const result = s.out;
			s.out = null;
			return { ...result!, high: s.base + s.els.length };
		});
		tab.high.set(number, Math.max(tab.high.get(number) ?? 0, out.high));
		return { ...out, fresh };
	}

	/** A frame's lines with its child frames' views in place of their iframes */
	async #inline(
		tab: TabViews,
		frame: Frame,
		number: number,
		out: Extracted,
		depth: number,
		budget: { frames: number }
	): Promise<ViewLine[]> {
		const holders = out.lines.filter((line) => line.fr !== undefined);
		const children = new Map<number, { frame: Frame; lines: ViewLine[]; scrollY: number }>();
		if (holders.length && depth < MAX_FRAME_DEPTH) {
			const state = tab.frames.get(number)!.state;
			for (const child of frame.childFrames()) {
				if (budget.frames <= 0) break;
				const owner = await child.frameElement().catch(() => null);
				if (!owner) continue;
				const index = await state
					.evaluate((s, el) => s.frames.indexOf(el as Element), owner)
					.catch(() => -1);
				void owner.dispose().catch(() => {});
				if (index < 0) continue;
				budget.frames--;
				let childNumber = tab.numbers.get(child);
				if (!childNumber) {
					childNumber = tab.nextFrame++;
					tab.numbers.set(child, childNumber);
				}
				const extracted = await timeout(
					this.#frame(tab, child, childNumber),
					FRAME_TIMEOUT_MS,
					'frame view'
				).catch(() => null);
				if (!extracted) continue;
				children.set(index, {
					frame: child,
					lines: await this.#inline(tab, child, childNumber, extracted, depth + 1, budget),
					scrollY: extracted.scrollY
				});
			}
		}
		const lines: ViewLine[] = [];
		for (const line of out.lines) {
			const flags = {
				...(line.b !== undefined ? { block: line.b } : {}),
				...(line.p ? { pinned: true } : {}),
				...(line.p === 2 ? { bottom: true } : {}),
				...(line.p === 3 ? { side: true } : {}),
				...(line.d ? { dialog: true } : {})
			};
			if (line.fr === undefined) {
				lines.push({ t: line.t, y: line.y, ...flags });
				continue;
			}
			const child = children.get(line.fr);
			if (!child || child.lines.length === 0) continue;
			let host = '';
			try {
				host = new URL(child.frame.url()).host;
			} catch {
				// about:srcdoc
			}
			const height = Math.max(1, line.h ?? 1);
			// Inside the frame's box, in the parent's coordinates; a frame small enough is one block
			const place = (y: number) => line.y + Math.min(height - 1, Math.max(0, y - child.scrollY));
			const block = line.b ?? (height <= out.vh * 0.75 ? line.y : undefined);
			const framed = { ...flags, ...(block !== undefined && !line.p ? { block } : {}) };
			lines.push({ t: `[frame${host ? ' ' + host : ''}]`, y: line.y, ...framed });
			for (const inner of child.lines) {
				lines.push({
					t: inner.t,
					y: place(inner.y),
					...(framed.block !== undefined ? { block: Math.min(framed.block, place(inner.y)) } : {}),
					...(line.p || inner.pinned ? { pinned: true } : {}),
					...(line.p === 2 || inner.bottom ? { bottom: true } : {}),
					...(line.p === 3 || inner.side ? { side: true } : {}),
					...(line.d || inner.dialog ? { dialog: true } : {})
				});
			}
			lines.push({ t: '[/frame]', y: place(child.lines.at(-1)!.y), ...framed });
		}
		return lines;
	}

	/**
	 * A screenshot (from `shoot`) with each ref of `refs` that is on screen boxed and labelled;
	 * `refs` null: those of a fresh view of what is on screen. The labels are drawn in a closed
	 * shadow root added from the isolated world and removed right after, whatever happens.
	 */
	markedScreenshot(
		page: Page,
		refs: string[] | null,
		shoot: () => Promise<Buffer>
	): Promise<{ data: Buffer; marks: number }> {
		return this.#exclusive(page, async () => {
			const tab = this.#tab(page);
			if (refs === null || !tab.frames.get(0) || tab.frames.get(0)!.frame.isDetached()) {
				const capture = await this.#capture(page);
				if (refs === null) {
					const onScreen = capture.lines.filter(
						(line) =>
							line.pinned || (line.y >= capture.scrollY && line.y < capture.scrollY + capture.vh)
					);
					refs = refsIn(onScreen.map((line) => line.t).join('\n'));
				}
			}
			const marks = await this.#marks(page, tab, refs);
			const main = tab.frames.get(0)!.state;
			const overlay = await main.evaluateHandle(drawMarks, marks).catch(() => null);
			try {
				return { data: await shoot(), marks: marks.length };
			} finally {
				await overlay?.evaluate((host) => host?.remove()).catch(() => {});
				void overlay?.dispose().catch(() => {});
			}
		});
	}

	/** Boxes of the refs that are on screen now, frames included */
	async #marks(page: Page, tab: TabViews, refs: string[]): Promise<Mark[]> {
		const size = await viewportOf(page);
		if (!size) return [];
		const byFrame = new Map<number, number[]>();
		for (const ref of refs) {
			const match = /^(?:f(\d+))?e(\d+)$/.exec(ref);
			if (!match) continue;
			const frame = Number(match[1] ?? 0);
			byFrame.set(frame, [...(byFrame.get(frame) ?? []), Number(match[2])]);
		}
		const marks: Mark[] = [];
		for (const [number, ns] of byFrame) {
			const entry = tab.frames.get(number);
			if (!entry || entry.frame.isDetached()) continue;
			// Where the frame's content starts on the main viewport, and the frame's own box
			let offset = { x: 0, y: 0 };
			let clip = { x: 0, y: 0, width: size.width, height: size.height };
			if (number !== 0) {
				const owner = await entry.frame.frameElement().catch(() => null);
				const box = owner ? await withDeadline(owner.boundingBox(), 3000) : null;
				const inset = owner
					? await withDeadline(
							owner.evaluate((node) => {
								const el = node as Element;
								const cs = getComputedStyle(el);
								return {
									x: el.clientLeft + (parseFloat(cs.paddingLeft) || 0),
									y: el.clientTop + (parseFloat(cs.paddingTop) || 0)
								};
							}),
							3000
						)
					: null;
				void owner?.dispose().catch(() => {});
				if (!box) continue;
				offset = { x: box.x + (inset?.x ?? 0), y: box.y + (inset?.y ?? 0) };
				clip = box;
			}
			const rects = await withDeadline(entry.state.evaluate(refRects, ns), FRAME_TIMEOUT_MS);
			for (const rect of rects ?? []) {
				const x = Math.max(rect.x + offset.x, clip.x, 0);
				const y = Math.max(rect.y + offset.y, clip.y, 0);
				const right = Math.min(rect.x + offset.x + rect.width, clip.x + clip.width, size.width);
				const bottom = Math.min(rect.y + offset.y + rect.height, clip.y + clip.height, size.height);
				if (right - x < 2 || bottom - y < 2) continue;
				const prefix = number === 0 ? '' : `f${number}`;
				marks.push({ ref: `${prefix}e${rect.n}`, x, y, width: right - x, height: bottom - y });
			}
		}
		return marks;
	}

	/**
	 * Runs a read-only function on the main frame's view state, in its isolated world (developer
	 * scripts: the audit's clickable elements without a ref). Null without a view or on timeout.
	 */
	evaluateMain<R>(page: Page, fn: (s: ViewState) => R): Promise<R | null> {
		return this.#exclusive(page, async () => {
			const entry = this.#tab(page).frames.get(0);
			if (!entry || entry.frame.isDetached()) return null;
			return withDeadline(entry.state.evaluate(fn) as Promise<R>, EXTRACT_TIMEOUT_MS);
		});
	}

	/**
	 * The ref of what covers a ref's element at its centre (an overlay link over a card title),
	 * when the views gave it one: what to click instead
	 */
	covering(page: Page, ref: string): Promise<string | null> {
		return this.#exclusive(page, async () => {
			const element = await this.#resolve(page, ref).catch(() => null);
			if (!element) return null;
			const entry = this.#tab(page).frames.get(Number(/^f(\d+)/.exec(ref)?.[1] ?? 0));
			try {
				const n = entry ? await withDeadline(entry.state.evaluate(coverOf, element), 3000) : null;
				return n ? `${ref.replace(/e\d+$/, '')}e${n}` : null;
			} finally {
				void element.dispose().catch(() => {});
			}
		});
	}

	/** The element behind a ref of the tab's view, or STALE_REF */
	resolve(page: Page, ref: string): Promise<ElementHandle> {
		return this.#exclusive(page, () => this.#resolve(page, ref));
	}

	async #resolve(page: Page, ref: string): Promise<ElementHandle> {
		const match = /^(?:f(\d+))?e(\d+)$/.exec(ref);
		if (!match) {
			throw new RpcFailure(
				'BAD_INPUT',
				`"${ref}" is not an element ref (like e12 or f1e3) from the page view.`
			);
		}
		const entry = this.#tabs.get(page)?.frames.get(Number(match[1] ?? 0));
		if (!entry || entry.frame.isDetached()) throw stale(ref);
		const handle = await entry.state
			.evaluateHandle((s, n) => {
				const el = n > s.base ? s.els[n - s.base - 1]?.deref() : undefined;
				return el && el.isConnected ? el : null;
			}, Number(match[2]))
			.catch(() => null);
		const element = handle?.asElement() ?? null;
		if (!element) {
			void handle?.dispose().catch(() => {});
			throw stale(ref);
		}
		return element as ElementHandle;
	}

	/**
	 * Where a ref's element is on the frame, normalised to the viewport (frames included);
	 * `reveal` scrolls it into view first. Null when it has no box (display:none meanwhile).
	 */
	box(page: Page, ref: string, reveal = false): Promise<ViewBox | null> {
		return this.#exclusive(page, async () => {
			const element = await this.#resolve(page, ref);
			try {
				if (reveal) await element.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
				const box = await withDeadline(element.boundingBox(), 3000);
				return normalizeBox(box, await viewportOf(page));
			} finally {
				void element.dispose().catch(() => {});
			}
		});
	}

	/**
	 * The element at a point of the frame (0..1) and the nearest of its ancestors that has a ref
	 * in the tab's views, through iframes the views include. No ref: what is there is not in
	 * any view (the agent cannot see or act on it).
	 */
	inspect(page: Page, x: number, y: number): Promise<DebugInspect> {
		return this.#exclusive(page, async () => {
			const tab = this.#tab(page);
			if (!tab.frames.get(0) || tab.frames.get(0)!.frame.isDetached()) await this.#capture(page);
			const size = await viewportOf(page);
			if (!size) return { ref: null, tag: null, box: null };
			const point = { x: x * size.width, y: y * size.height };
			const offset = { x: 0, y: 0 };
			let frame = page.mainFrame();
			let number = 0;
			for (let depth = 0; depth <= MAX_FRAME_DEPTH; depth++) {
				const entry = tab.frames.get(number);
				if (!entry || entry.frame !== frame || frame.isDetached()) break;
				const at = { x: point.x - offset.x, y: point.y - offset.y };
				const hit = await withDeadline(entry.state.evaluate(hitTest, at), FRAME_TIMEOUT_MS);
				if (!hit) break;
				const box = hit.rect
					? normalizeBox({ ...hit.rect, x: hit.rect.x + offset.x, y: hit.rect.y + offset.y }, size)
					: null;
				if (!hit.frame) {
					const prefix = number === 0 ? '' : `f${number}`;
					return { ref: hit.n ? `${prefix}e${hit.n}` : null, tag: hit.tag, box };
				}
				// An iframe: continue inside it, if the views include it
				const handle = await entry.state.evaluateHandle(frameAt, at).catch(() => null);
				const child = await handle
					?.asElement()
					?.contentFrame()
					.catch(() => null);
				void handle?.dispose().catch(() => {});
				const childNumber = child ? tab.numbers.get(child) : undefined;
				if (!child || childNumber === undefined) return { ref: null, tag: hit.tag, box };
				offset.x += hit.frame.dx;
				offset.y += hit.frame.dy;
				frame = child;
				number = childNumber;
			}
			return { ref: null, tag: null, box: null };
		});
	}
}

type Hit = {
	tag: string | null;
	n: number | null;
	rect: { x: number; y: number; width: number; height: number } | null;
	/** An iframe: where its content starts in this frame's viewport */
	frame: { dx: number; dy: number } | null;
};

/** Runs in the frame (isolated world): the deepest element at the point, and its nearest ref */
function hitTest(s: ViewState, p: { x: number; y: number }): Hit {
	let el = document.elementFromPoint(p.x, p.y);
	while (el && el.shadowRoot) {
		const inner = el.shadowRoot.elementFromPoint(p.x, p.y);
		if (!inner || inner === el) break;
		el = inner;
	}
	if (!el) return { tag: null, n: null, rect: null, frame: null };
	const tag = el.tagName.toLowerCase();
	const rectOf = (node: Element) => {
		const r = node.getBoundingClientRect();
		return { x: r.left, y: r.top, width: r.width, height: r.height };
	};
	if (tag === 'iframe' || tag === 'frame') {
		const r = el.getBoundingClientRect();
		const cs = getComputedStyle(el);
		return {
			tag,
			n: null,
			rect: rectOf(el),
			frame: {
				dx: r.left + el.clientLeft + (parseFloat(cs.paddingLeft) || 0),
				dy: r.top + el.clientTop + (parseFloat(cs.paddingTop) || 0)
			}
		};
	}
	for (
		let node: Element | null = el;
		node;
		node = node.parentElement ?? ((node.getRootNode() as ShadowRoot).host || null)
	) {
		const n = s.ids.get(node);
		if (n) return { tag, n, rect: rectOf(node), frame: null };
	}
	return { tag, n: null, rect: rectOf(el), frame: null };
}

/** Runs in the frame (isolated world): the ref number of what covers el's centre, if any */
function coverOf(s: ViewState, node: Node): number | null {
	const el = node as Element;
	const r = el.getBoundingClientRect();
	const x = r.left + r.width / 2;
	const y = r.top + r.height / 2;
	if (r.width < 1 || r.height < 1 || x < 0 || y < 0 || x >= innerWidth || y >= innerHeight)
		return null;
	const hit = (el.getRootNode() as Document | ShadowRoot).elementFromPoint(x, y);
	if (!hit || hit === el || el.contains(hit)) return null;
	for (
		let a: Element | null = hit;
		a;
		a = a.parentElement ?? ((a.getRootNode() as ShadowRoot).host || null)
	) {
		if (a === el) return null;
		const n = s.ids.get(a);
		if (n) return n;
	}
	return null;
}

/** Runs in the frame (isolated world): viewport boxes of the visible elements with these refs */
function refRects(
	s: ViewState,
	ns: number[]
): { n: number; x: number; y: number; width: number; height: number }[] {
	const out: { n: number; x: number; y: number; width: number; height: number }[] = [];
	for (const n of ns) {
		const el = n > s.base ? s.els[n - s.base - 1]?.deref() : undefined;
		if (!el || !el.isConnected) continue;
		if (el.checkVisibility && !el.checkVisibility({ visibilityProperty: true })) continue;
		const r = el.getBoundingClientRect();
		if (r.width < 2 || r.height < 2) continue;
		if (r.bottom <= 0 || r.right <= 0 || r.top >= innerHeight || r.left >= innerWidth) continue;
		out.push({ n, x: r.left, y: r.top, width: r.width, height: r.height });
	}
	return out;
}

/** Runs in the main frame (isolated world): the ref labels, in a closed shadow root */
function drawMarks(_s: ViewState, marks: Mark[]): Element {
	const host = document.createElement('div');
	const pin = (el: HTMLElement, css: Record<string, string>) => {
		for (const [key, value] of Object.entries(css)) el.style.setProperty(key, value, 'important');
	};
	pin(host, {
		all: 'initial',
		position: 'fixed',
		inset: '0',
		'z-index': '2147483647',
		'pointer-events': 'none',
		display: 'block'
	});
	const root = host.attachShadow({ mode: 'closed' });
	const colors = ['#d7263d', '#1b998b', '#2e5eaa', '#f46036', '#7b2cbf', '#2d6a4f'];
	marks.forEach((mark, index) => {
		const color = colors[index % colors.length]!;
		const box = document.createElement('div');
		pin(box, {
			position: 'absolute',
			left: `${mark.x}px`,
			top: `${mark.y}px`,
			width: `${mark.width}px`,
			height: `${mark.height}px`,
			outline: `1.5px solid ${color}`,
			'box-sizing': 'border-box'
		});
		const label = document.createElement('div');
		label.textContent = mark.ref;
		pin(label, {
			position: 'absolute',
			left: `${mark.x}px`,
			top: `${mark.y >= 12 ? mark.y - 12 : mark.y}px`,
			font: 'bold 10px/12px monospace',
			color: '#fff',
			background: color,
			padding: '0 2px',
			'white-space': 'nowrap'
		});
		root.append(box, label);
	});
	document.documentElement.appendChild(host);
	return host;
}

/** Runs in the frame: the iframe element at the point (`hitTest` found one) */
function frameAt(_s: ViewState, p: { x: number; y: number }): Element | null {
	let el = document.elementFromPoint(p.x, p.y);
	while (el && el.shadowRoot) {
		const inner = el.shadowRoot.elementFromPoint(p.x, p.y);
		if (!inner || inner === el) break;
		el = inner;
	}
	return el && /^i?frame$/i.test(el.tagName) ? el : null;
}

/** The main frame's viewport (CSS px), which normalised boxes and points refer to */
async function viewportOf(page: Page): Promise<{ width: number; height: number } | null> {
	return withDeadline(
		page.evaluate(() => ({ width: innerWidth, height: innerHeight })),
		3000
	);
}

/** The promise's value, or null when it fails or takes longer than `ms` */
function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T | null> {
	return new Promise((resolve) => {
		const timer = setTimeout(() => resolve(null), ms);
		promise.then(
			(value) => {
				clearTimeout(timer);
				resolve(value);
			},
			() => {
				clearTimeout(timer);
				resolve(null);
			}
		);
	});
}

/**
 * A box in CSS px of the main frame → 0..1 of its viewport (what the live view's frame shows).
 * Null without a box or a viewport; boxes partly off screen keep their real extent.
 */
export function normalizeBox(
	box: { x: number; y: number; width: number; height: number } | null,
	viewport: { width: number; height: number } | null
): ViewBox | null {
	if (!box || !viewport || viewport.width <= 0 || viewport.height <= 0) return null;
	if (![box.x, box.y, box.width, box.height].every(Number.isFinite)) return null;
	const round = (value: number) => Math.round(value * 10_000) / 10_000;
	return {
		x: round(box.x / viewport.width),
		y: round(box.y / viewport.height),
		width: round(box.width / viewport.width),
		height: round(box.height / viewport.height)
	};
}
