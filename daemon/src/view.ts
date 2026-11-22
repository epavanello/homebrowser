/**
 * The page view: what is actually rendered on screen, as short pseudo-markdown with refs on
 * interactive elements. It replaces both the accessibility snapshot (30–46k characters on a
 * search results page, mostly tracking URLs and wrapper nodes) and the page's innerText (compact
 * but with nothing to act on).
 *
 * - `extract` runs inside each frame, in patchright's isolated world (the page's own scripts
 *   cannot see it), and walks the rendered DOM: computed visibility, boxes, clipping by
 *   overflow:hidden ancestors, aria-hidden/inert, open shadow roots and slots, a modal dialog
 *   first. Each output line carries its top in document coordinates.
 * - Refs (`e12`, `f1e3` in the first iframe) are kept in a state object that lives in that same
 *   isolated world and is reached through a handle the daemon holds: the DOM is never marked.
 *   A ref keeps its number for the life of the document, and numbers continue across the tab's
 *   documents, so a ref from a page the tab has left is stale instead of naming something else.
 * - The daemon cuts the lines into chunks of a few screens (`chunkView`) from the tab's reading
 *   position, and searches them (`findInView`). Secrets are redacted before either.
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

const MAX_FRAMES = 20;
const MAX_FRAME_DEPTH = 3;
const EXTRACT_TIMEOUT_MS = 15_000;
const FRAME_TIMEOUT_MS = 5_000;
/** After scrolling to a chunk, lazy content gets this long to appear */
const SCROLL_SETTLE_MS = 600;
/** Lines of context around each `find` match */
const FIND_CONTEXT = 1;

// ─── Formatting helpers (pure; also injected into the page, so self-contained) ───────────────

/**
 * How a link's URL is shown: host + path for other sites (no query string, long paths cut),
 * the path alone for the same site (which the view then leaves out), '' for what is not a web
 * page. Redirectors that carry the target in a parameter are unwrapped; opaque ones ('' here)
 * fall back to the host the page shows (`linkUrl`).
 */
export function shortUrl(href: string, base: string): string {
	let url: URL;
	try {
		url = new URL(href, base);
	} catch {
		return '';
	}
	if (url.protocol === 'mailto:') return href.split('?')[0]!;
	if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
	for (const key of ['url', 'q', 'u', 'target', 'dest', 'redirect']) {
		const inner = url.searchParams.get(key);
		if (
			inner &&
			/^https?:\/\//.test(inner) &&
			/\/(url|goto|redirect|out|l\.php|link)/.test(url.pathname)
		) {
			return shortUrl(inner, base);
		}
	}
	if (/\/(goto|aclk)$/.test(url.pathname)) return '';
	let path = url.pathname.replace(/\/$/, '');
	try {
		path = decodeURIComponent(path);
	} catch {
		// keep it encoded
	}
	if (path.length > 45) path = path.slice(0, 44) + '…';
	let same = false;
	try {
		same = url.host === new URL(base).host;
	} catch {
		// no base
	}
	return same ? path || '/' : url.host.replace(/^www\./, '') + path;
}

/** Which URL a link shows in the view, if any */
export function linkUrl(link: {
	/** `shortUrl` of its href */
	full: string;
	/** The host and path the page itself shows next to the link (search results' cite) */
	cite: string;
	/** An anchor on this very page */
	samePage: boolean;
	/** The link is its block's main content, not a few words inside running text */
	standalone: boolean;
	/** The same href was shown earlier in this view */
	shown: boolean;
	/** It points at an image (galleries) */
	image: boolean;
}): string {
	if (link.image || link.shown || link.full.startsWith('/')) return '';
	if (!link.full) return link.cite;
	if (link.samePage) return '';
	if (link.standalone) return link.full;
	return link.full.split('/')[0]!;
}

export function quote(text: string, max = 80): string {
	return '"' + (text.length > max ? text.slice(0, max - 1) + '…' : text) + '"';
}

export function linkLabel(name: string, url: string, ref: string, states: string): string {
	const shown = name.length > 140 ? name.slice(0, 139) + '…' : name;
	return `[${shown}${url ? ' → ' + url : ''} ${ref}${states}]`;
}

export function fieldLabel(field: {
	kind: string;
	label: string;
	value: string;
	placeholder: string;
	autocomplete: string;
	ref: string;
	states: string;
	description: string;
}): string {
	let out = `[${field.kind} ${quote(field.label)}`;
	if (field.value) out += ` = ${quote(field.value)}`;
	if (field.placeholder && field.placeholder !== field.label) {
		out += ` placeholder=${quote(field.placeholder, 40)}`;
	}
	const auto = field.autocomplete;
	if (auto && auto !== 'off' && auto !== 'on') out += ` autocomplete=${auto}`;
	out += ` ${field.ref}${field.states}]`;
	if (field.description) out += ` (${field.description.slice(0, 160)})`;
	return out;
}

export function selectLabel(
	label: string,
	selected: string[],
	options: string[],
	ref: string,
	states: string
): string {
	const listed = options.slice(0, 12).filter(Boolean);
	const more = options.length > 12 ? ` +${options.length - 12}` : '';
	return `[select ${quote(label)} = ${quote(selected.join(', '))} ${ref}${states}] options: ${listed.join(' | ')}${more}`;
}

/** A control label seen before in the view ("About this result" on every result) is shortened */
export function repeatShortener(): (label: string) => string {
	const counts = new Map<string, number>();
	return (label) => {
		const count = (counts.get(label) ?? 0) + 1;
		counts.set(label, count);
		return count > 1 && label.length > 18 ? label.slice(0, 14) + '…' : label;
	};
}

// ─── The extractor (runs in the page) ─────────────────────────────────────────────────────

/** One line of the view: text, top in document px, pinned (position:fixed), in the modal */
type RawLine = { t: string; y: number; p?: 1; d?: 1; fr?: number; h?: number };

/**
 * `scrollY` and `vh` are those of the page's scroller: the window, or (when the window does not
 * scroll) the element that does, like an app's main pane; `box` is where to wheel over it.
 */
type Extracted = {
	lines: RawLine[];
	vh: number;
	vw: number;
	scrollY: number;
	box: { x: number; y: number };
};

/** Lives in the frame's isolated world: refs → elements, for the life of the document */
export type ViewState = {
	/** Ref numbers of this document start after `base` */
	base: number;
	els: WeakRef<Element>[];
	ids: WeakMap<Element, number>;
	/** Visible iframes of the last extraction, in view order (lines carry their index) */
	frames: Element[];
	/** What scrolls the page when the window does not (null: the window) */
	scroller: Element | null;
	out: Extracted | null;
};

type ExtractArg = {
	prev: ViewState | null;
	base: number;
	/** `f1` inside the first iframe, '' in the page itself */
	prefix: string;
	/** Fields whose value is never shown */
	secret: string;
	/** A payment provider's frame: no field value is shown */
	allSecret: boolean;
};

function extract(arg: ExtractArg): ViewState {
	const state: ViewState = arg.prev ?? {
		base: arg.base,
		els: [],
		ids: new WeakMap(),
		frames: [],
		scroller: null,
		out: null
	};
	state.frames = [];
	const lines: RawLine[] = [];
	const sx = scrollX;
	const sy = scrollY;
	state.out = {
		lines,
		vh: innerHeight,
		vw: innerWidth,
		scrollY: sy,
		box: { x: innerWidth / 2, y: innerHeight / 2 }
	};
	if (!document.body) return state;
	const docW = Math.max(document.documentElement.scrollWidth, innerWidth);

	const SKIP = new Set([
		'SCRIPT',
		'STYLE',
		'NOSCRIPT',
		'TEMPLATE',
		'HEAD',
		'META',
		'LINK',
		'CANVAS',
		'VIDEO',
		'AUDIO',
		'PICTURE',
		'SOURCE',
		'TRACK',
		'MAP',
		'OBJECT',
		'EMBED'
	]);
	const clean = (text: string | null | undefined) =>
		(text || '').replace(/[\s\u200e\u200f]+/g, ' ').trim();
	const styles = new Map<Element, CSSStyleDeclaration>();
	const style = (el: Element) => {
		let s = styles.get(el);
		if (!s) styles.set(el, (s = getComputedStyle(el)));
		return s;
	};
	const range = document.createRange();

	// The window scrolls the page, or (app shells, a scrolling body) the largest element that does
	let scroller: Element | null = null;
	const top = document.scrollingElement || document.documentElement;
	if (top.scrollHeight <= innerHeight + 2) {
		let best = (innerWidth * innerHeight) / 4;
		for (const el of document.querySelectorAll('body, body *')) {
			if (el.scrollHeight <= el.clientHeight + 2 || el.clientHeight < innerHeight / 3) continue;
			if (!/^(auto|scroll)$/.test(style(el).overflowY)) continue;
			const area = el.clientWidth * el.clientHeight;
			if (area > best) {
				best = area;
				scroller = el;
			}
		}
	}
	state.scroller = scroller;
	/** Document y of a viewport rect top: in the scroller's content when there is one */
	let yBase = sy;
	if (scroller) {
		const box = scroller.getBoundingClientRect();
		yBase = scroller.scrollTop - box.top;
		state.out.vh = scroller.clientHeight;
		state.out.scrollY = scroller.scrollTop;
		state.out.box = {
			x: Math.min(innerWidth - 1, Math.max(0, box.left + box.width / 2)),
			y: Math.min(innerHeight - 1, Math.max(0, box.top + box.height / 2))
		};
	}
	let inScroller = scroller ? 0 : 1;

	// ── Visibility: what a sighted user can actually see ──
	type Clip = { l: number; t: number; r: number; b: number } | null;
	const clips = new Map<Element, Clip>();
	/** The area an element can paint into, after overflow:hidden ancestors clip it */
	function clipRect(el: Element | null): Clip {
		if (!el || el === document.documentElement || el === document.body) return null;
		const cached = clips.get(el);
		if (cached !== undefined) return cached;
		const parent = el.parentElement ?? ((el.getRootNode() as ShadowRoot).host || null);
		let rect = clipRect(parent);
		const s = style(el);
		if (s.position === 'fixed') rect = null;
		if (s.overflowX !== 'visible' || s.overflowY !== 'visible' || s.clipPath !== 'none') {
			const r = el.getBoundingClientRect();
			const own = { l: r.left, t: r.top, r: r.right, b: r.bottom };
			const clipped = (overflow: string) =>
				overflow === 'hidden' || overflow === 'clip' || s.clipPath !== 'none';
			if (!clipped(s.overflowX)) {
				own.l = -1e9;
				own.r = 1e9;
			}
			if (!clipped(s.overflowY)) {
				own.t = -1e9;
				own.b = 1e9;
			}
			rect = rect
				? {
						l: Math.max(rect.l, own.l),
						t: Math.max(rect.t, own.t),
						r: Math.min(rect.r, own.r),
						b: Math.min(rect.b, own.b)
					}
				: own;
		}
		clips.set(el, rect);
		return rect;
	}
	function boxVisible(r: DOMRect, el: Element): boolean {
		if (r.width < 2 || r.height < 2) return false; // sr-only (1x1) and collapsed boxes
		// pushed off the page (left:-9999px, top:-9999px)
		if (r.right + sx <= 0 || r.bottom + yBase <= 0 || r.left + sx >= docW) return false;
		const c = clipRect(el);
		// clipped away: carousel slides, collapsed accordions, sr-only clip
		if (c && (r.right <= c.l + 1 || r.left >= c.r - 1 || r.bottom <= c.t + 1 || r.top >= c.b - 1))
			return false;
		return true;
	}
	function hiddenSubtree(el: Element): boolean {
		const html = el as HTMLElement;
		if (html.hidden || html.inert || el.getAttribute('aria-hidden') === 'true') return true;
		const s = style(el);
		if (s.display === 'contents') return false;
		if (s.display === 'none' || s.contentVisibility === 'hidden') return true;
		if (Number(s.opacity) === 0) return true;
		return s.clip === 'rect(0px, 0px, 0px, 0px)' || /inset\(50%\)/.test(s.clipPath);
	}
	const seen = (el: Element) =>
		style(el).visibility !== 'hidden' && style(el).visibility !== 'collapse';

	// ── Names and labels ──
	const root = (el: Element) => el.getRootNode() as Document | ShadowRoot;
	const byIds = (el: Element, attr: string) =>
		clean(
			(el.getAttribute(attr) || '')
				.split(/\s+/)
				.filter(Boolean)
				.map((id) => (root(el).getElementById?.(id) as HTMLElement | null)?.innerText || '')
				.join(' ')
		);
	function labelOf(el: Element): string {
		const aria = el.getAttribute('aria-label');
		if (aria) return clean(aria);
		const by = byIds(el, 'aria-labelledby');
		if (by) return by;
		const labels = (el as HTMLInputElement).labels;
		if (labels && labels.length) return clean([...labels].map((l) => l.innerText).join(' '));
		return clean(el.getAttribute('title'));
	}
	const blockOf = (el: Element, top: Element) => {
		let node: Element = el;
		while (node !== top && node.parentElement && /^inline/.test(style(node).display)) {
			node = node.parentElement;
		}
		return node;
	};
	/** The text a sighted user reads inside el (innerText also returns sr-only and clipped text) */
	function visibleText(el: Element): string {
		let out = '';
		let lastBlock: Element | null = null;
		let lastTop = 0;
		let lastBottom = -1e9;
		const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
		for (let n = walker.nextNode(); n; n = walker.nextNode()) {
			const p = n.parentElement;
			const raw = n.textContent || '';
			if (!p || !raw.trim()) continue;
			let hidden = false;
			for (let a: Element | null = p; a && a !== el.parentElement; a = a.parentElement) {
				if (hiddenSubtree(a) || !seen(a)) {
					hidden = true;
					break;
				}
				const ar = a.getBoundingClientRect();
				const as = style(a);
				if (
					(ar.width < 2 || ar.height < 2) &&
					(as.overflowX !== 'visible' || a.children.length === 0)
				) {
					hidden = true;
					break;
				}
			}
			if (hidden) continue;
			range.selectNodeContents(n);
			const r = range.getBoundingClientRect();
			if (!boxVisible(r, p)) continue;
			// Blocks stacked inside one control (a result's title over its site name) stay apart
			const block = blockOf(p, el);
			const sep =
				out && lastBlock && block !== lastBlock
					? r.top >= lastBottom - 1 || r.bottom <= lastTop + 1
						? ' · '
						: ' '
					: /^\s/.test(raw)
						? ' '
						: '';
			out += sep + raw.trim() + (/\s$/.test(raw) ? ' ' : '');
			lastBlock = block;
			lastTop = r.top;
			lastBottom = r.bottom;
		}
		return clean(out);
	}
	function nameOf(el: Element): string {
		const text = visibleText(el);
		if (text) return text;
		const aria = clean(el.getAttribute('aria-label')) || byIds(el, 'aria-labelledby');
		if (aria) return aria;
		const img = el.querySelector('img[alt], svg[aria-label], [role=img][aria-label]');
		let name = clean(img?.getAttribute('alt') || img?.getAttribute('aria-label'));
		// Icon-only controls: the screen-reader text (sr-only spans, shadow DOM labels)
		if (!name) name = clean(el.textContent) || clean(el.shadowRoot?.textContent);
		if (!name)
			name = clean(el.shadowRoot?.querySelector('[aria-label]')?.getAttribute('aria-label'));
		return name || clean((el as HTMLInputElement).value || el.getAttribute('title'));
	}

	// ── Output: blocks and inline text ──
	let line = '';
	let lineY = 0;
	let linePinned = false;
	let pending = '';
	let glue = false; // the previous text ended without whitespace: join the next one directly
	let pinned = 0; // inside position:fixed
	let inModal = false;
	const recentNames: string[] = [];
	const add = (entry: RawLine) => {
		if (linePinned) entry.p = 1;
		if (inModal) entry.d = 1;
		lines.push(entry);
	};
	function flush(): void {
		let t = line.replace(/\s+/g, ' ').trim().replace(/^· /, '');
		line = '';
		if (!t || /^[-·|•,.;:]+$/.test(t)) return;
		if (!t.includes('[') && recentNames.includes(t)) return; // a card title repeated after its link
		if (pending) {
			t = pending + t;
			pending = '';
		}
		if (lines[lines.length - 1]?.t !== t) add({ t, y: lineY });
	}
	function push(text: string, y: number, joinable = false): void {
		if (!text) return;
		if (!line) {
			lineY = y;
			// Fixed, or outside the scrolling pane: on screen whatever the scroll position
			linePinned = pinned > 0 || inScroller === 0;
		}
		if (line && !/\s$/.test(line) && !(joinable && glue) && !/^[,.;:!?)]/.test(text)) line += ' ';
		line += text;
		glue = false;
	}
	function block(fn: () => void, prefix = ''): void {
		flush();
		if (prefix) pending = prefix;
		fn();
		flush();
		if (pending === prefix) pending = '';
	}
	function ref(el: Element): string {
		let n = state.ids.get(el);
		if (!n) {
			state.els.push(new WeakRef(el));
			n = state.base + state.els.length;
			state.ids.set(el, n);
		}
		return `${arg.prefix}e${n}`;
	}

	const INTERACTIVE_ROLES = new Set([
		'button',
		'link',
		'checkbox',
		'radio',
		'switch',
		'tab',
		'menuitem',
		'menuitemcheckbox',
		'menuitemradio',
		'option',
		'combobox',
		'textbox',
		'searchbox',
		'slider',
		'spinbutton',
		'treeitem'
	]);
	const FIELD_ROLES = [
		'textbox',
		'searchbox',
		'combobox',
		'checkbox',
		'radio',
		'switch',
		'slider',
		'spinbutton'
	];
	const states = (el: Element) => {
		const out: string[] = [];
		const a = (name: string) => el.getAttribute(name);
		const control = el as HTMLInputElement;
		if (control.disabled || a('aria-disabled') === 'true') out.push('disabled');
		if (a('aria-expanded') === 'true') out.push('expanded');
		if (a('aria-expanded') === 'false') out.push('collapsed');
		if (a('aria-pressed') === 'true') out.push('pressed');
		if (
			a('aria-selected') === 'true' ||
			a('aria-current') === 'page' ||
			a('aria-current') === 'true'
		)
			out.push('current');
		if (control.required || a('aria-required') === 'true') out.push('required');
		let invalid = a('aria-invalid') === 'true';
		try {
			invalid ||= el.matches(':user-invalid');
		} catch {
			// older engines
		}
		if (invalid) out.push('invalid');
		return out.length ? ' ' + out.join(' ') : '';
	};
	const shortRepeat = repeatShortener();

	function field(el: Element, role: string): string {
		const input = el as HTMLInputElement;
		const tag = el.tagName;
		const type = (el.getAttribute('type') || '').toLowerCase();
		const label = labelOf(el);
		const placeholder = clean(
			el.getAttribute('placeholder') || el.getAttribute('aria-placeholder')
		);
		const description = byIds(el, 'aria-describedby') || byIds(el, 'aria-errormessage');
		const id = ref(el);
		if (
			type === 'checkbox' ||
			type === 'radio' ||
			role === 'checkbox' ||
			role === 'radio' ||
			role === 'switch'
		) {
			const on = input.checked || el.getAttribute('aria-checked') === 'true';
			return `[${on ? 'x' : ' '}] ${label || nameOf(el)} ${id}${states(el)}`;
		}
		if (tag === 'SELECT') {
			const options = [...(el as HTMLSelectElement).options];
			return selectLabel(
				label,
				options.filter((o) => o.selected).map((o) => clean(o.text)),
				options.map((o) => clean(o.text)),
				id,
				states(el)
			);
		}
		if (type === 'submit' || type === 'button' || type === 'reset' || type === 'image')
			return `[button ${quote(input.value || label || type)} ${id}${states(el)}]`;
		if (type === 'file') return `[file ${quote(label)} ${id}${states(el)}]`;
		const kind =
			role === 'combobox' || el.getAttribute('aria-autocomplete') || el.getAttribute('list')
				? 'combobox'
				: type === 'search' || role === 'searchbox'
					? 'search'
					: tag === 'TEXTAREA'
						? 'textarea'
						: [
									'email',
									'password',
									'tel',
									'number',
									'date',
									'time',
									'url',
									'datetime-local',
									'month'
							  ].includes(type)
							? type
							: 'textbox';
		const raw = input.value ?? (el as HTMLElement).innerText ?? '';
		let secret = arg.allSecret || type === 'password';
		try {
			secret ||= el.matches(arg.secret);
		} catch {
			secret = true;
		}
		return fieldLabel({
			kind,
			label: label || placeholder || clean(el.getAttribute('name')),
			value: secret ? (raw ? '••••' : '') : clean(raw),
			placeholder,
			autocomplete: el.getAttribute('autocomplete') || '',
			ref: id,
			states: states(el),
			description
		});
	}

	const landmark = (el: Element) => {
		const role = el.getAttribute('role');
		const tag = el.tagName;
		if (tag === 'NAV' || role === 'navigation') return 'nav';
		if (tag === 'FOOTER' || role === 'contentinfo') return 'footer';
		if (tag === 'HEADER' || role === 'banner') return 'header';
		if (role === 'dialog' || role === 'alertdialog' || tag === 'DIALOG') return 'dialog';
		return '';
	};
	const shownHrefs = new Set<string>();
	const shownLinks = new Set<string>();
	let chrome = 0; // inside nav/header/footer: no URLs on links
	let skip: Element | null = null; // the modal, once rendered first

	function children(el: Element): ArrayLike<Node> {
		if (el.shadowRoot) return el.shadowRoot.childNodes;
		if (el.tagName === 'SLOT') {
			const assigned = (el as HTMLSlotElement).assignedNodes({ flatten: true });
			return assigned.length ? assigned : el.childNodes;
		}
		return el.childNodes;
	}
	function kids(el: Element): void {
		for (const child of Array.from(children(el))) walk(child);
	}

	function walk(node: Node): void {
		if (node.nodeType === 3) {
			const parent = node.parentElement;
			if (!parent || !seen(parent)) return;
			const raw = node.textContent || '';
			const t = clean(raw);
			if (!t) return;
			range.selectNodeContents(node);
			const r = range.getBoundingClientRect();
			if (!boxVisible(r, parent)) return;
			push(t, r.top + yBase, !/^\s/.test(raw));
			glue = !/\s$/.test(raw);
			return;
		}
		if (node.nodeType !== 1) return;
		const el = node as Element;
		if (el === skip || SKIP.has(el.tagName) || el.tagName.toLowerCase() === 'svg') return;
		if (hiddenSubtree(el)) return;
		const fixed = style(el).position === 'fixed';
		if (fixed) pinned++;
		if (el === scroller) inScroller++;
		element(el);
		if (el === scroller) inScroller--;
		if (fixed) pinned--;
	}

	function element(el: Element): void {
		const s = style(el);
		const contents = s.display === 'contents';
		const r = el.getBoundingClientRect();
		const y = r.top + yBase;
		if (!contents) {
			// A 0-size box can still have visible overflowing children, unless it clips them
			const clipsKids = s.overflowX !== 'visible' || s.overflowY !== 'visible';
			if ((r.width < 2 || r.height < 2) && (clipsKids || el.children.length === 0)) return;
			if (r.width >= 2 && r.height >= 2 && !boxVisible(r, el) && clipsKids) return;
		}
		const role = el.getAttribute('role') || '';
		const tag = el.tagName;

		// Frames: the daemon inlines each frame's own view here
		if (tag === 'IFRAME' || tag === 'FRAME') {
			if (!seen(el) || !boxVisible(r, el)) return;
			flush();
			state.frames.push(el);
			add({ t: '', y, fr: state.frames.length - 1, h: r.height });
			return;
		}
		// Form controls
		if (
			tag === 'INPUT' ||
			tag === 'TEXTAREA' ||
			tag === 'SELECT' ||
			(FIELD_ROLES.includes(role) && !el.querySelector('input,textarea,select'))
		) {
			if (tag === 'INPUT' && (el as HTMLInputElement).type === 'hidden') return;
			if (!seen(el) || !boxVisible(r, el)) return;
			push(field(el, role), y);
			return;
		}
		// Checkbox/radio in its label: one item. A custom one (the real input visually hidden, the
		// label is what the user sees) takes its ref on the label, which is what gets clicked.
		const control = tag === 'LABEL' ? (el as HTMLLabelElement).control : null;
		if (
			control &&
			control instanceof HTMLInputElement &&
			['checkbox', 'radio'].includes(control.type) &&
			!el.querySelector('a, button')
		) {
			const cr = control.getBoundingClientRect();
			const hiddenInput = !(
				seen(control) &&
				boxVisible(cr, control) &&
				Number(style(control).opacity) > 0
			);
			if (hiddenInput || el.contains(control)) {
				const on = control.checked;
				const text = visibleText(el) || labelOf(control);
				push(`[${on ? 'x' : ' '}] ${text} ${ref(hiddenInput ? el : control)}${states(control)}`, y);
				return;
			}
		}
		// Links
		if ((tag === 'A' && el.hasAttribute('href')) || role === 'link') {
			if (!seen(el) && !el.querySelector('*')) return;
			const raw = nameOf(el);
			const cite = /https?:\/\/(\S+)((?:\s›\s[^\s›]+)*)/.exec(raw);
			const name = raw
				.replace(/https?:\/\/\S+(\s›\s[^\s›]+)*( …|\.\.\.)?/g, '')
				.replace(/(\s*·\s*){2,}/g, ' · ')
				.replace(/^\s*·\s*|\s*·\s*$/g, '')
				.trim();
			if (!name) return;
			const headingEl = el.querySelector('h1,h2,h3,h4,[role=heading]');
			recentNames.push(clean((headingEl as HTMLElement | null)?.innerText || name));
			if (recentNames.length > 6) recentNames.shift();
			const href = (el as HTMLAnchorElement).href || '';
			let url = '';
			if (!chrome) {
				let blockAncestor = el.parentElement;
				while (
					blockAncestor &&
					blockAncestor !== document.body &&
					/^inline/.test(style(blockAncestor).display)
				)
					blockAncestor = blockAncestor.parentElement;
				let samePage = false;
				try {
					const u = new URL(href, location.href);
					samePage = u.host === location.host && u.pathname === location.pathname;
				} catch {
					// not a URL
				}
				url = linkUrl({
					full: shortUrl(href, location.href),
					cite: cite
						? (cite[1] + cite[2]!.replace(/\s›\s/g, '/')).replace(/^www\./, '').slice(0, 60)
						: '',
					samePage,
					standalone:
						!blockAncestor ||
						clean((blockAncestor as HTMLElement).innerText).length <= name.length + 40,
					shown: shownHrefs.has(href),
					image: /\.(jpe?g|png|webp|gif|avif|svg)(\?|$)/i.test(el.getAttribute('href') || '')
				});
				if (url) shownHrefs.add(href);
			}
			const key = href + '|' + name;
			if (href && shownLinks.has(key)) return; // the same link again (card overlay, image + title)
			shownLinks.add(key);
			const text = linkLabel(name, url, ref(el), states(el));
			if (headingEl && !chrome) block(() => push(text, y), '## ');
			else push(text, y);
			return;
		}
		// Buttons and other actionable roles
		if (tag === 'BUTTON' || tag === 'SUMMARY' || INTERACTIVE_ROLES.has(role)) {
			if (!seen(el) && !el.querySelector('*')) return;
			const name = nameOf(el);
			const kind =
				role === 'option'
					? 'option'
					: role === 'tab'
						? 'tab'
						: role.startsWith('menuitem')
							? 'menuitem'
							: 'button';
			push(`[${kind} ${quote(shortRepeat(name || '(icon)'), 60)} ${ref(el)}${states(el)}]`, y);
			return;
		}
		if (tag === 'IMG') return;

		// Headings
		const level =
			/^H([1-6])$/.exec(tag)?.[1] ??
			(role === 'heading' ? el.getAttribute('aria-level') || '2' : '');
		if (level) {
			block(() => kids(el), '#'.repeat(Math.min(Number(level) || 2, 3)) + ' ');
			return;
		}
		const mark = landmark(el);
		if (mark) {
			const dialog = mark === 'dialog';
			flush();
			const before = lines.length;
			if (!dialog) chrome++;
			block(() => kids(el), mark === 'nav' ? 'nav: ' : '');
			if (!dialog) chrome--;
			if (dialog && lines.length > before) {
				const like = (other: RawLine, t: string): RawLine => ({
					t,
					y: other.y,
					...(other.p ? { p: 1 } : {}),
					...(other.d ? { d: 1 } : {})
				});
				lines.splice(before, 0, like(lines[before]!, `[dialog ${quote(labelOf(el), 60)}]`));
				lines.push(like(lines[lines.length - 1]!, '[/dialog]'));
			}
			return;
		}
		if ((tag === 'LI' || role === 'listitem') && chrome) {
			push(line && !/·\s*$/.test(line) ? '·' : '', y);
			kids(el);
			return;
		}
		if (tag === 'LI' || role === 'listitem' || role === 'row') {
			block(() => kids(el), tag === 'LI' || role === 'listitem' ? '- ' : '| ');
			return;
		}
		if (tag === 'TR') {
			block(() => {
				for (const cell of Array.from(el.children)) {
					kids(cell);
					push('|', y);
				}
			}, '| ');
			return;
		}
		if (tag === 'FIELDSET') {
			const legend = el.querySelector('legend');
			block(() => {
				if (legend) push(`${clean(legend.innerText)}:`, y);
				flush();
				for (const child of Array.from(children(el))) if (child !== legend) walk(child);
			});
			return;
		}
		if (tag === 'BR') {
			flush();
			return;
		}
		const ps = el.parentElement && style(el.parentElement);
		const flexRow =
			ps &&
			/flex/.test(ps.display) &&
			/^row/.test(ps.flexDirection) &&
			ps.flexWrap === 'nowrap' &&
			r.height < 60;
		if (contents || /^inline/.test(s.display) || flexRow) {
			if (flexRow) glue = false;
			kids(el);
			if (flexRow) glue = false;
		} else block(() => kids(el));
	}

	// A modal dialog hides the rest of the page from the user: it comes first
	const modal = [
		...document.querySelectorAll(
			'dialog[open], [aria-modal=true], [role=dialog], [role=alertdialog]'
		)
	].find((d) => {
		const r = d.getBoundingClientRect();
		return !hiddenSubtree(d) && seen(d) && r.width > 100 && r.height > 50;
	});
	if (modal) {
		inModal = true;
		walk(modal);
		flush();
		add({ t: '--- page behind the dialog ---', y: -1 });
		inModal = false;
		skip = modal;
	}
	kids(document.body);
	flush();
	return state;
}

/** Helpers `extract` calls, declared next to it in the page (it is sent as source) */
const PAGE_HELPERS = [
	shortUrl,
	linkUrl,
	quote,
	linkLabel,
	fieldLabel,
	selectLabel,
	repeatShortener
];

/**
 * `extract` with its helpers, as one function for `evaluateHandle`: Playwright sends a page
 * function as its source text, so the helpers' declarations go in front of it.
 */
const extractInPage = ((arg: ExtractArg) => extract(arg)) as (arg: unknown) => ViewState;
const extractSource = `(arg) => {\n${PAGE_HELPERS.map(String).join('\n')}\nreturn (${String(extract)})(arg);\n}`;
extractInPage.toString = () => extractSource;

// ─── Chunks and search (pure) ───────────────────────────────────────────────────────────────

/** A line of the whole page's view, frames inlined and secrets redacted */
export type ViewLine = { t: string; y: number; pinned?: boolean; dialog?: boolean };

export type Chunk = {
	text: string;
	/** Where the next chunk starts (document px) */
	end: number;
	more: { screens: number; chars: number } | null;
	above: { screens: number; chars: number } | null;
};

const size = (lines: ViewLine[]) => lines.reduce((total, line) => total + line.t.length + 1, 0);

/**
 * The lines whose top is within `screens` viewport heights from `start`, cut to `maxChars` at
 * a line boundary (whatever does not fit starts the next chunk, so nothing is skipped). The
 * modal dialog always comes first; position:fixed lines (headers, banners) only in the first
 * chunk. `--- fold ---` marks the end of the screen at `start`.
 */
export function chunkView(
	lines: ViewLine[],
	options: { start: number; vh: number; screens?: number; maxChars?: number; first: boolean }
): Chunk {
	const { start, first } = options;
	const vh = options.vh > 0 ? options.vh : 800;
	const maxChars = options.maxChars ?? VIEW_MAX_CHARS;
	let end = start + (options.screens ?? VIEW_SCREENS) * vh;
	const dialog = lines.filter((line) => line.dialog);
	const flowing = lines.filter((line) => !line.dialog && !line.pinned);
	const pinned = first ? lines.filter((line) => !line.dialog && line.pinned) : [];
	const budget = maxChars - size(dialog) - size(pinned);
	const inRange = (line: ViewLine) => line.y >= start && line.y < end;
	if (size(flowing.filter(inRange)) > budget) {
		// Fill by position: the first line that does not fit moves the chunk's end up to it
		const tops = [...new Set(flowing.filter(inRange).map((line) => line.y))].sort((a, b) => a - b);
		let used = 0;
		for (const [index, top] of tops.entries()) {
			used += size(flowing.filter((line) => line.y === top));
			if (used > budget && index > 0) {
				end = top;
				break;
			}
		}
	}
	const shown: string[] = [];
	let fold = false;
	for (const line of lines) {
		if (line.dialog) shown.push(line.t);
		else if (line.pinned ? first : inRange(line)) {
			if (!fold && !line.pinned && line.y >= start + vh) {
				fold = true;
				shown.push('--- fold ---');
			}
			shown.push(line.t);
		}
	}
	if (shown.at(-1) === '--- fold ---') shown.pop();
	let text = shown.join('\n');
	if (text.length > maxChars) text = text.slice(0, maxChars - 1) + '…';
	const left = (list: ViewLine[], from: number, to: number) => {
		if (list.length === 0) return null;
		const tops = list.map((line) => line.y);
		const span = Math.max(to, ...tops) - Math.min(from, ...tops);
		return { screens: Math.max(1, Math.ceil(span / vh)), chars: size(list) };
	};
	const below = flowing.filter((line) => line.y >= end);
	const aboveLines = first && start > 0 ? flowing.filter((line) => line.y < start) : [];
	return {
		text,
		end,
		more: below.length ? left(below, end, Math.max(...below.map((line) => line.y)) + 1) : null,
		above: aboveLines.length ? left(aboveLines, 0, start) : null
	};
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

// ─── The daemon's side ──────────────────────────────────────────────────────────────────────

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
			first: true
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
				first: k === 1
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
		const result = chunkView(capture.lines, { start, vh: capture.vh, first: wanted === 1 });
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
			lines: lines.map((line) => ({ ...line, t: redact(line.t, secrets) })),
			vh: top.vh,
			vw: top.vw,
			scrollY: top.scrollY,
			box: top.box,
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
			const flags = { ...(line.p ? { pinned: true } : {}), ...(line.d ? { dialog: true } : {}) };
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
			// Inside the frame's box, in the parent's coordinates
			const place = (y: number) => line.y + Math.min(height - 1, Math.max(0, y - child.scrollY));
			lines.push({ t: `[frame${host ? ' ' + host : ''}]`, y: line.y, ...flags });
			for (const inner of child.lines) {
				lines.push({
					t: inner.t,
					y: place(inner.y),
					...(line.p || inner.pinned ? { pinned: true } : {}),
					...(line.d || inner.dialog ? { dialog: true } : {})
				});
			}
			lines.push({ t: '[/frame]', y: place(child.lines.at(-1)!.y), ...flags });
		}
		return lines;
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
