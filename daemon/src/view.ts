/**
 * The page view: what is actually rendered on screen, as short pseudo-markdown with refs on
 * interactive elements. It replaces both the accessibility snapshot (30–46k characters on a
 * search results page, mostly tracking URLs and wrapper nodes) and the page's innerText (compact
 * but with nothing to act on).
 *
 * - `extract` runs inside each frame, in patchright's isolated world (the page's own scripts
 *   cannot see it), and walks the rendered DOM: computed visibility, boxes, clipping by
 *   overflow:hidden ancestors, inert, open shadow roots and slots (not aria-hidden), a modal dialog
 *   first. Each output line carries its top in document coordinates.
 * - Refs (`e12`, `f1e3` in the first iframe) are kept in a state object that lives in that same
 *   isolated world and is reached through a handle the daemon holds: the DOM is never marked
 *   (a screenshot with ref marks adds its labels only for the moment of the screenshot).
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

export function sliderLabel(
	label: string,
	value: string,
	min: string,
	max: string,
	ref: string,
	states: string
): string {
	let out = `[slider ${quote(label)}`;
	if (value) out += ` = ${value.length > 40 ? quote(value, 40) : value}`;
	if (min) out += ` min=${min}`;
	if (max) out += ` max=${max}`;
	return `${out} ${ref}${states}]`;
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
	// What is right of the viewport is only on the page if the page scrolls sideways
	const sideways = [document.documentElement, document.body].every(
		(el) => !/^(hidden|clip)$/.test(getComputedStyle(el).overflowX)
	);
	const docW = sideways ? Math.max(document.documentElement.scrollWidth, innerWidth) : innerWidth;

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
	// Invisible formatting (bidi isolates, zero-width spaces, BOM) and icon-font glyphs go
	const clean = (text: string | null | undefined) =>
		(text || '')
			.replace(/[\u200b-\u200f\u2066-\u2069\ufeff\ue000-\uf8ff]/g, '')
			.replace(/\s+/g, ' ')
			.trim();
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
	/**
	 * Not rendered at all. aria-hidden is not in here: it hides from screen readers, not from
	 * the eye, and sites draw visible prices inside it next to a 1px screen-reader copy (which
	 * the box checks drop instead).
	 */
	function hiddenSubtree(el: Element): boolean {
		const html = el as HTMLElement;
		if (html.hidden || html.inert) return true;
		const s = style(el);
		if (s.display === 'contents') return false;
		if (s.display === 'none' || s.contentVisibility === 'hidden') return true;
		if (Number(s.opacity) === 0) return true;
		return s.clip === 'rect(0px, 0px, 0px, 0px)' || /inset\(50%\)/.test(s.clipPath);
	}
	const seen = (el: Element) =>
		style(el).visibility !== 'hidden' && style(el).visibility !== 'collapse';
	/** An icon font's ligature ("shopping_cart" drawn as a cart): not text anyone reads */
	const ICON_CLASS = /(^|\s)(icons?|material-(icons|symbols)[\w-]*|fa[srb]?|glyphicon)(\s|$)/;
	const iconGlyph = (parent: Element, text: string) =>
		/^[a-z][a-z0-9_]{1,30}$/.test(text) &&
		(/icon|symbol|glyph|awesome/i.test(style(parent).fontFamily) ||
			ICON_CLASS.test(parent.getAttribute('class') || ''));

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
	/**
	 * The text a sighted user reads inside el (innerText also returns sr-only and clipped text),
	 * leaving out what is inside `skip` (a card's own controls, listed after it)
	 */
	function visibleText(el: Element, skip?: Set<Element>): string {
		let out = '';
		let lastRight = -1e9;
		let lastBlock: Element | null = null;
		let lastTop = 0;
		let lastBottom = -1e9;
		// Through open shadow roots and slots (the flat tree), as it is drawn
		const visit = (node: Node, top: boolean): void => {
			if (node.nodeType === 3) {
				text(node);
				return;
			}
			if (node.nodeType !== 1) return;
			const a = node as Element;
			if (SKIP.has(a.tagName) || (!top && skip?.has(a))) return;
			if (hiddenSubtree(a) || !seen(a)) return;
			const ar = a.getBoundingClientRect();
			const as = style(a);
			if (
				as.display !== 'contents' &&
				(ar.width < 2 || ar.height < 2) &&
				(as.overflowX !== 'visible' || a.children.length === 0)
			)
				return;
			for (const child of Array.from(children(a))) visit(child, false);
		};
		const text = (n: Node) => {
			const p = n.parentElement;
			const raw = n.textContent || '';
			if (!p || !raw.trim() || iconGlyph(p, raw.trim())) return;
			range.selectNodeContents(n);
			const r = range.getBoundingClientRect();
			if (!boxVisible(r, p)) return;
			// Blocks stacked inside one control (a result's title over its site name) stay apart
			const block = blockOf(p, el);
			const sep =
				out && lastBlock && block !== lastBlock
					? r.top >= lastBottom - 1 || r.bottom <= lastTop + 1
						? ' · '
						: ' '
					: /^\s/.test(raw) || r.left - lastRight > 3 // apart on screen (a margin)
						? ' '
						: '';
			out += sep + raw.trim() + (/\s$/.test(raw) ? ' ' : '');
			lastBlock = block;
			lastTop = r.top;
			lastBottom = r.bottom;
			lastRight = r.right;
		};
		visit(el, true);
		return clean(out);
	}
	/** A control's name, and whether it only came from an image's alt text (a thumbnail) */
	function nameInfo(el: Element, skip?: Set<Element>): { name: string; image: boolean } {
		const text = visibleText(el, skip);
		const aria = clean(el.getAttribute('aria-label')) || byIds(el, 'aria-labelledby');
		// A logo's ".it" or a lone "+" says less than the label the site gives it
		if (text && !(aria && aria.length <= 100 && text.replace(/[^\p{L}\p{N}]/gu, '').length <= 3))
			return { name: text, image: false };
		if (aria) return { name: aria, image: false };
		if (text) return { name: text, image: false };
		const img = el.querySelector('img[alt], svg[aria-label], [role=img][aria-label]');
		const alt = clean(img?.getAttribute('alt') || img?.getAttribute('aria-label'));
		if (alt) return { name: alt, image: true };
		// Icon-only controls: the screen-reader text (sr-only spans, shadow DOM labels)
		let name = clean((el as HTMLElement).innerText) || clean(el.shadowRoot?.textContent);
		if (!name)
			name = clean(el.shadowRoot?.querySelector('[aria-label]')?.getAttribute('aria-label'));
		const toggle = /^(checkbox|radio)$/.test((el as HTMLInputElement).type || '');
		if (!name && !toggle) name = clean((el as HTMLInputElement).value);
		return { name: name || clean(el.getAttribute('title')), image: false };
	}
	const nameOf = (el: Element) => nameInfo(el).name;
	/** What an unnamed icon button does, from the words in its classes and test ids */
	const ICON_WORDS =
		/(close|menu|search|cart|basket|bag|account|user|profile|login|minus|plus|decrease|increase|next|prev|previous|back|share|like|favou?rite|wishlist|heart|settings|filter|sort|play|pause|delete|remove|edit|more|chat|help|notification|bell|language|expand|collapse|download|upload|copy|print|zoom|fullscreen|mute|volume)/i;
	function iconHint(el: Element): string {
		for (let a: Element | null = el, depth = 0; a && depth < 2; a = a.parentElement, depth++) {
			const hints = [a.getAttribute('class'), a.id, a.getAttribute('data-testid')].join(' ');
			const word = ICON_WORDS.exec(hints)?.[1];
			if (word) return word.toLowerCase();
		}
		const use = el.querySelector('use')?.getAttribute('href') || '';
		return ICON_WORDS.exec(use)?.[1]?.toLowerCase() || '';
	}
	/** − / + next to a number field: what they step */
	function stepperName(el: Element, text: string): string {
		const box = el.parentElement;
		if (!box || box.children.length > 6) return '';
		const field = [...box.children].find((c) =>
			c.matches('input[type=number], [role=spinbutton], :has(> input[type=number])')
		);
		if (!field) return '';
		const hint = (text + ' ' + iconHint(el)).toLowerCase();
		let down = /^[-−–]$|minus|decrease|less|remove/.test(hint);
		let up = /^\+$|plus|increase|more|add/.test(hint);
		if (!down && !up) {
			// By position: before the field steps down, after it up
			const before = el.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING;
			down = !!before;
			up = !before;
		}
		const what = (labelOf(field) || 'quantity').toLowerCase();
		return `${down ? 'decrease' : 'increase'} ${what}`;
	}
	/** An unlabelled checkbox: the short text right next to it, if nothing else is there */
	function nearbyText(el: Element): string {
		for (let a = el.parentElement, depth = 0; a && depth < 2; a = a.parentElement, depth++) {
			if ([...a.querySelectorAll('input, select, textarea, button')].some((c) => c !== el))
				return '';
			const text = visibleText(a);
			if (text) return text.length <= 80 ? text : '';
		}
		return '';
	}

	// ── Output: blocks and inline text ──
	let line = '';
	let lineY = 0;
	let linePinned = false;
	let pending = '';
	let glue = false; // the previous text ended without whitespace: join the next one directly
	let lastText = { right: -1e9, top: 0, bottom: 0 }; // where the previous text ended on screen
	let pinned = 0; // inside position:fixed, or a sticky element stuck to the screen
	let inModal = false;
	/** Names of recent text links: a card title repeated right after its link is left out */
	const recentNames: string[] = [];
	const add = (entry: RawLine) => {
		if (linePinned) entry.p = 1;
		if (inModal) entry.d = 1;
		lines.push(entry);
	};
	function flush(): void {
		let t = line
			.replace(/\s+/g, ' ')
			.replace(/(\s*·\s*){2,}/g, ' · ') // separators left by links that were not shown
			.trim()
			.replace(/^(· ?)+|( ?·)+$/g, '')
			.trim();
		// A link followed by its own text again ("[Earn 749 credits e3] Earn 749 credits"), and a
		// checkbox named by the text right after it
		t = t
			.replace(/(\[([^[\]]+?)(?: → \S+)? (?:f\d+)?e\d+[^\]]*\]) \2(?=$|\s*[[(·|])/g, '$1')
			.replace(/([[(][x ][\])] (.+?) (?:f\d+)?e\d+(?: [a-z]+)*) \2(?=$|\s*[[(·|])/g, '$1');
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
	/** Checkboxes and radios show their state as [x] / (x) */
	const states = (el: Element) => {
		const out: string[] = [];
		const a = (name: string) => el.getAttribute(name);
		const control = el as HTMLInputElement;
		if (control.disabled || a('aria-disabled') === 'true') out.push('disabled');
		if (a('aria-expanded') === 'true') out.push('expanded');
		if (a('aria-expanded') === 'false') out.push('collapsed');
		if (a('aria-pressed') === 'true') out.push('pressed');
		if (
			a('aria-checked') === 'true' &&
			el.tagName !== 'INPUT' &&
			!/^(checkbox|radio|switch)$/.test(a('role') || '')
		)
			out.push('checked');
		if (a('aria-selected') === 'true') out.push('selected');
		const current = a('aria-current');
		if (current && current !== 'false') out.push('current');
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
	/** A card selected only by a class ("variant selected"): trusted when its siblings lack it */
	function classState(el: Element): string {
		const token = [...el.classList].find(
			(c) =>
				/(^|[-_])(selected|active|checked|current)$/i.test(c) &&
				!/(in|un|non-?)(active|selected|checked)/i.test(c)
		);
		const parent = el.parentElement;
		if (!token || !parent) return '';
		const peers = [...parent.children].filter((c) => c !== el && c.tagName === el.tagName);
		if (peers.length === 0 || peers.some((peer) => peer.classList.contains(token))) return '';
		return ' selected';
	}
	const shortRepeat = repeatShortener();
	const isRadio = (el: Element) =>
		(el.tagName === 'INPUT' && (el as HTMLInputElement).type === 'radio') ||
		/^(radio|menuitemradio)$/.test(el.getAttribute('role') || '');
	const toggleBox = (el: Element, on: boolean) =>
		isRadio(el) ? (on ? '(x)' : '( )') : on ? '[x]' : '[ ]';

	/** The visible label right before a field that carries the same label: said once */
	function dropEcho(label: string): void {
		if (!label) return;
		const same = (t: string) =>
			t === label || t === label + ':' || (t.length >= 4 && label.startsWith(t));
		const current = line.replace(/\s+/g, ' ').trim();
		if (current) {
			if (same(current)) line = '';
			else if (current.endsWith(' ' + label)) line = current.slice(0, -label.length);
			return;
		}
		const last = lines[lines.length - 1];
		if (last && !pending && !last.fr && !/[[#]/.test(last.t) && same(last.t)) lines.pop();
	}

	function field(el: Element, role: string): string {
		const input = el as HTMLInputElement;
		const tag = el.tagName;
		const type = tag === 'INPUT' ? input.type : (el.getAttribute('type') || '').toLowerCase();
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
			const name = label || nameOf(el) || nearbyText(el) || '(no label)';
			return `${toggleBox(el, on)} ${name} ${id}${states(el)}`;
		}
		if (type === 'range' || role === 'slider') {
			const aria = (name: string) => el.getAttribute(name) || '';
			const native = type === 'range';
			dropEcho(label);
			return sliderLabel(
				label || nearbyText(el),
				native ? input.value : aria('aria-valuetext') || aria('aria-valuenow'),
				native ? input.min || '0' : aria('aria-valuemin'),
				native ? input.max || '100' : aria('aria-valuemax'),
				id,
				states(el)
			);
		}
		if (tag === 'SELECT') {
			const options = [...(el as HTMLSelectElement).options];
			dropEcho(label);
			return selectLabel(
				label,
				options.filter((o) => o.selected).map((o) => clean(o.text)),
				options.map((o) => clean(o.text)),
				id,
				states(el)
			);
		}
		if (type === 'submit' || type === 'button' || type === 'reset' || type === 'image') {
			const hint = iconHint(el);
			const name = input.value || label || (hint ? `(icon: ${hint})` : type);
			return `[button ${quote(name)} ${id}${states(el)}]`;
		}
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
		const shown = label || placeholder || clean(el.getAttribute('name'));
		dropEcho(shown);
		return fieldLabel({
			kind,
			label: shown,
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
	/** Links shown so far, by href and box: the same link drawn twice over one card is one */
	const shownLinks: { href: string; box: Rect; name: string }[] = [];
	let chrome = 0; // inside nav/header/footer: no URLs on links
	let modal: Element | null = null; // rendered first, skipped in the page behind it
	let modalDone = false;

	type Rect = { left: number; top: number; right: number; bottom: number };
	/** An inline link around blocks has a degenerate box of its own: its children's then */
	function boxOf(el: Element): Rect {
		const r = el.getBoundingClientRect();
		if (r.width >= 2 && r.height >= 2) return r;
		const box = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
		for (const child of el.children) {
			const c = child.getBoundingClientRect();
			if (c.width < 2 || c.height < 2) continue;
			box.left = Math.min(box.left, c.left);
			box.top = Math.min(box.top, c.top);
			box.right = Math.max(box.right, c.right);
			box.bottom = Math.max(box.bottom, c.bottom);
		}
		return box;
	}
	const area = (r: Rect) => Math.max(0, r.right - r.left) * Math.max(0, r.bottom - r.top);
	/**
	 * An overlay link over a card and the card's title link: same href and name, one box inside
	 * the other. A comment count linking to the same post is a control of its own.
	 */
	function shownOver(href: string, box: Rect, name: string): boolean {
		const words = (text: string) =>
			text
				.toLowerCase()
				.replace(/[^\p{L}\p{N}]+/gu, ' ')
				.trim();
		return shownLinks.some((shown) => {
			if (shown.href !== href) return false;
			const [a, b] = [words(shown.name), words(name)];
			if (!a.includes(b) && !b.includes(a)) return false;
			const overlap = area({
				left: Math.max(shown.box.left, box.left),
				top: Math.max(shown.box.top, box.top),
				right: Math.min(shown.box.right, box.right),
				bottom: Math.min(shown.box.bottom, box.bottom)
			});
			return overlap > 0 && overlap >= 0.6 * Math.min(area(shown.box), area(box));
		});
	}
	/** An empty link laid over a whole card (absolutely positioned): the card it covers */
	function coveredCard(el: Element): Element | null {
		if (!/^(absolute|fixed)$/.test(style(el).position)) return null;
		const box = boxOf(el);
		for (let c = el.parentElement, depth = 0; c && depth < 4; c = c.parentElement, depth++) {
			const r = c.getBoundingClientRect();
			if (area(r) > 0.3 * innerWidth * innerHeight) return null;
			const overlap = area({
				left: Math.max(r.left, box.left),
				top: Math.max(r.top, box.top),
				right: Math.min(r.right, box.right),
				bottom: Math.min(r.bottom, box.bottom)
			});
			if (area(r) > 100 && overlap >= 0.8 * area(r)) return c;
		}
		return null;
	}
	/** A card whose text is the name of a link over it: its text is not repeated after it */
	let swallow: Element | null = null;
	/** A thumbnail whose card also has a text link to the same place: the text link is enough */
	function titledNearby(el: Element, href: string): boolean {
		let card = el.parentElement;
		for (let depth = 0; card && depth < 4; card = card.parentElement, depth++) {
			if (area(card.getBoundingClientRect()) > 0.3 * innerWidth * innerHeight) return false;
			for (const other of card.querySelectorAll('a[href]')) {
				if (other !== el && (other as HTMLAnchorElement).href === href && visibleText(other))
					return true;
			}
		}
		return false;
	}

	// ── Clickable elements without a role: handlers, tabindex, a pointer cursor ──
	const CONTROLS =
		'a[href], button, input:not([type=hidden]), select, textarea, summary, [contenteditable=""], [contenteditable=true], [role=button], [role=link], [role=checkbox], [role=radio], [role=switch], [role=tab], [role=menuitem], [role=option], [role=combobox], [role=textbox], [role=slider]';
	const NOT_CLICKABLE =
		/^(LABEL|BODY|HTML|IFRAME|FRAME|VIDEO|FORM|TABLE|TBODY|THEAD|TFOOT|TD|TH|MAIN|NAV|HEADER|FOOTER|DIALOG|FIELDSET|OPTION|UL|OL|DL)$/;
	const CONTAINER_ROLES =
		/^(dialog|alertdialog|listbox|menu|menubar|tablist|tree|treegrid|grid|table|navigation|main|region|banner|contentinfo|form|search|toolbar|radiogroup|group|list|feed|log|tabpanel|application|document|article|presentation|none)$/;
	/** Pointer-cursor boxes too large to be one control: their children may be */
	const bigPointer = new WeakSet<Element>();
	type Clickable = { name: string; image: boolean; controls: Element[] };
	/**
	 * A clickable element the page gives no role: an onclick or jsaction click handler, a
	 * tabindex, or the outermost box with a pointer cursor. Only one with something to name it,
	 * no bigger than a card, and not a wrapper around real controls (a few small ones inside,
	 * like a "save" heart, are listed after it).
	 */
	function clickable(
		el: Element,
		r: DOMRect,
		s: CSSStyleDeclaration,
		role: string
	): Clickable | null {
		if (NOT_CLICKABLE.test(el.tagName) || (role && CONTAINER_ROLES.test(role))) return null;
		const tabindex = el.getAttribute('tabindex');
		const handler =
			el.hasAttribute('onclick') ||
			/click/.test(el.getAttribute('jsaction') || '') ||
			(tabindex !== null && tabindex.trim() !== '' && Number(tabindex) >= 0);
		const pointer = s.cursor === 'pointer';
		if (!handler) {
			if (!pointer) return null;
			const parent = el.parentElement;
			if (parent && style(parent).cursor === 'pointer' && !bigPointer.has(parent)) return null;
		}
		const screen = innerWidth * innerHeight;
		if (r.width * r.height > 0.3 * screen || r.height > 0.6 * innerHeight) {
			if (pointer) bigPointer.add(el);
			return null;
		}
		if (r.width < 8 || r.height < 8) return null;
		// Under something else (a link laid over the whole card): clicks go to that instead
		const cx = r.left + r.width / 2;
		const cy = r.top + r.height / 2;
		if (cx >= 0 && cy >= 0 && cx < innerWidth && cy < innerHeight) {
			// Asked of el's own tree (document or shadow root), so hosts do not count as on top
			const hit = (el.getRootNode() as Document | ShadowRoot).elementFromPoint(cx, cy);
			if (hit && hit !== el && !el.contains(hit) && !hit.contains(el)) return null;
		}
		// A scrolling region (tabindex for the keyboard), a form, media
		if (/^(auto|scroll)$/.test(s.overflowY) && el.scrollHeight > el.clientHeight + 2) return null;
		if (el.querySelector('iframe, video, input:not([type=hidden]), select, textarea')) return null;
		const found = [...el.querySelectorAll(CONTROLS)];
		const controls = found.filter((c) => !found.some((o) => o !== c && o.contains(c)));
		const controlText = controls.reduce((n, c) => n + visibleText(c).length, 0);
		if (controls.length > 3 || controlText > 25) return null;
		const skip = new Set(controls);
		// Its own words, not only those of the controls inside it
		const own =
			visibleText(el, skip) ||
			clean(el.getAttribute('aria-label')) ||
			clean(
				[...el.querySelectorAll('img[alt]')]
					.find((img) => !controls.some((c) => c.contains(img)))
					?.getAttribute('alt')
			);
		if (!own || own.length > 200) return null;
		// A holder of controls with a number between them (votes): the controls are the thing
		if (controls.length && own.length < 12) return null;
		return { ...nameInfo(el, skip), controls };
	}
	function card(el: Element, y: number, found: Clickable): void {
		const id = ref(el);
		const st =
			states(el) + (/selected|checked|current|pressed/.test(states(el)) ? '' : classState(el));
		const label =
			found.name.includes(' · ') || found.name.length > 50
				? linkLabel(found.name, '', id, st)
				: `[button ${quote(shortRepeat(found.name), 60)} ${id}${st}]`;
		const heading = el.querySelector('h1,h2,h3,h4,h5,h6,[role=heading]');
		if (!found.image) {
			recentNames.push(heading ? visibleText(heading) : found.name);
			if (recentNames.length > 6) recentNames.shift();
		}
		const prefix =
			heading || /^H[1-6]$/.test(el.tagName) || el.getAttribute('role') === 'heading'
				? '## '
				: el.tagName === 'LI'
					? '- '
					: '';
		const render = () => {
			push(label, y);
			for (const control of found.controls) walk(control);
		};
		if (prefix) block(render, prefix);
		else render();
	}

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
	/** position:fixed, or sticky and stuck to the screen now: chrome that stays while scrolling */
	function pinnedBox(el: Element): boolean {
		const s = style(el);
		if (s.position === 'fixed') return true;
		if (s.position !== 'sticky') return false;
		const r = el.getBoundingClientRect();
		const view = scroller ? scroller.getBoundingClientRect() : { top: 0, bottom: innerHeight };
		const top = parseFloat(s.top);
		const bottom = parseFloat(s.bottom);
		return (
			(!Number.isNaN(top) && Math.abs(r.top - view.top - top) < 2) ||
			(!Number.isNaN(bottom) && Math.abs(view.bottom - r.bottom - bottom) < 2)
		);
	}

	function walk(node: Node): void {
		if (node.nodeType === 3) {
			const parent = node.parentElement;
			if (!parent || !seen(parent) || swallow?.contains(node)) return;
			const raw = node.textContent || '';
			const t = clean(raw);
			if (!t) return;
			range.selectNodeContents(node);
			const r = range.getBoundingClientRect();
			if (!boxVisible(r, parent) || iconGlyph(parent, t)) return;
			// Apart on the same screen line (a margin between two spans): not one word
			const apart =
				r.left - lastText.right > 3 && r.top < lastText.bottom && r.bottom > lastText.top;
			push(t, r.top + yBase, !/^\s/.test(raw) && !apart);
			glue = !/\s$/.test(raw);
			lastText = { right: r.right, top: r.top, bottom: r.bottom };
			return;
		}
		if (node.nodeType !== 1) return;
		const el = node as Element;
		if ((el === modal && modalDone) || SKIP.has(el.tagName) || el.tagName.toLowerCase() === 'svg')
			return;
		if (hiddenSubtree(el)) return;
		const stays = pinnedBox(el);
		if (stays) pinned++;
		if (el === scroller) inScroller++;
		element(el);
		if (el === scroller) inScroller--;
		if (stays) pinned--;
	}

	/**
	 * A control is there to see: visible itself or through a child (visibility can be turned
	 * back on inside), and its box not off screen (an off-canvas menu slid away)
	 */
	function onScreen(el: Element, r: DOMRect): boolean {
		if (!seen(el) && ![...el.querySelectorAll('*')].some(seen)) return false;
		return r.width < 2 || r.height < 2 || boxVisible(r, el);
	}

	/** Marks the lines from `before` on as a dialog's */
	function wrapDialog(before: number, el: Element): void {
		if (lines.length <= before) return;
		const like = (other: RawLine, t: string): RawLine => ({
			t,
			y: other.y,
			...(other.p ? { p: 1 } : {}),
			...(other.d ? { d: 1 } : {})
		});
		lines.splice(before, 0, like(lines[before]!, `[dialog ${quote(labelOf(el), 60)}]`));
		lines.push(like(lines[lines.length - 1]!, '[/dialog]'));
	}

	function element(el: Element): void {
		const s = style(el);
		const tag = el.tagName;
		if (tag === 'BR') {
			flush();
			return;
		}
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
			if (tag === 'SELECT') flush(); // its options end the line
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
			const text = visibleText(el);
			if (hiddenInput || el.contains(control)) {
				const target = ref(hiddenInput ? el : control);
				// The hidden-checkbox dropdown trick: a menu button drawn by its label
				if (control.getAttribute('role') === 'button') {
					const name = text || labelOf(control) || '(icon)';
					push(`[button ${quote(shortRepeat(name), 60)} ${target}${states(control)}]`, y);
					return;
				}
				const name = text || labelOf(control);
				push(`${toggleBox(control, control.checked)} ${name} ${target}${states(control)}`, y);
				return;
			}
			// A visible checkbox elsewhere already shows this label as its name
			if (text && labelOf(control).includes(text)) return;
		}
		// Links
		if ((tag === 'A' && el.hasAttribute('href')) || role === 'link') {
			if (!onScreen(el, r)) return;
			let info = nameInfo(el);
			// An empty link over a card (shopping results): named by the card's text
			const cover = visibleText(el) ? null : coveredCard(el);
			if (cover) {
				// The title link to the same place is part of the name; other controls are not
				const href = (el as HTMLAnchorElement).href;
				const controls = [...cover.querySelectorAll(CONTROLS)].filter(
					(c) => !c.contains(el) && !(href && (c as HTMLAnchorElement).href === href)
				);
				const text = visibleText(cover, new Set(controls));
				if (text) info = { name: text, image: false };
			}
			const raw = info.name;
			const cite = /https?:\/\/(\S+)((?:\s›\s[^\s›]+)*)/.exec(raw);
			const name = raw
				.replace(/https?:\/\/\S+(\s›\s[^\s›]+)*( …|\.\.\.)?/g, '')
				.replace(/(\s*·\s*){2,}/g, ' · ')
				.replace(/^\s*·\s*|\s*·\s*$/g, '')
				.trim();
			const href = (el as HTMLAnchorElement).href || '';
			if (!name) {
				// A nameless wrapper (role=link) around the real link
				if (el.querySelector('a[href]')) kids(el);
				// A picture without alt text that links somewhere (a logo, a figure)
				else if (
					r.width >= 16 &&
					r.height >= 16 &&
					el.querySelector('img, svg, picture, [role=img]')
				)
					push(linkLabel('(image)', shortUrl(href, location.href), ref(el), states(el)), y);
				return;
			}
			const box = boxOf(el);
			// The same link again: an overlay over its card, a thumbnail next to its title
			if (href && (shownOver(href, box, name) || (info.image && titledNearby(el, href)))) return;
			if (href) shownLinks.push({ href, box, name });
			if (cover) swallow = cover;
			const headingEl = (cover ?? el).querySelector('h1,h2,h3,h4,[role=heading]');
			if (!info.image) {
				recentNames.push(clean((headingEl as HTMLElement | null)?.innerText || name));
				if (recentNames.length > 6) recentNames.shift();
			}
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
			// A filter link drawn as a checkbox: its state
			const box2 = el.querySelector(
				'input[type=checkbox], input[type=radio], [role=checkbox], [role=radio]'
			);
			const checked =
				el.getAttribute('aria-checked') ??
				(box2
					? String(
							(box2 as HTMLInputElement).checked || box2.getAttribute('aria-checked') === 'true'
						)
					: null);
			const text =
				checked !== null
					? `${box2 && isRadio(box2) ? (checked === 'true' ? '(x)' : '( )') : checked === 'true' ? '[x]' : '[ ]'} ${name.length > 140 ? name.slice(0, 139) + '…' : name} ${ref(el)}${states(el).replace(' checked', '')}`
					: linkLabel(name, url, ref(el), states(el));
			if (headingEl && !chrome) block(() => push(text, y), '## ');
			else push(text, y);
			return;
		}
		// Buttons and other actionable roles
		if (tag === 'BUTTON' || tag === 'SUMMARY' || INTERACTIVE_ROLES.has(role)) {
			if (!onScreen(el, r)) return;
			let name = nameOf(el);
			// − / + beside a quantity, icon buttons: say what they do
			if (!name || /^[-−–+]$/.test(name)) name = stepperName(el, name) || name;
			if (!name) {
				const hint = iconHint(el);
				name = hint ? `(icon: ${hint})` : '(icon)';
			}
			const kind =
				role === 'option'
					? 'option'
					: role === 'tab'
						? 'tab'
						: role.startsWith('menuitem')
							? 'menuitem'
							: 'button';
			push(`[${kind} ${quote(shortRepeat(name), 60)} ${ref(el)}${states(el)}]`, y);
			return;
		}
		if (tag !== 'TR') {
			const found = seen(el) ? clickable(el, r, s, role) : null;
			if (found) {
				card(el, y, found);
				return;
			}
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
		let mark = landmark(el);
		// A "dialog" in the page's flow (a filters sidebar) is just part of the page
		if (mark === 'dialog' && el !== modal && !pinned && !/^(fixed|absolute)$/.test(s.position))
			mark = '';
		if (mark) {
			const dialog = mark === 'dialog';
			flush();
			const before = lines.length;
			if (!dialog) chrome++;
			block(() => kids(el), mark === 'nav' ? 'nav: ' : '');
			if (!dialog) chrome--;
			if (dialog) wrapDialog(before, el);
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
			// A clickable row (a mail list): its ref at the end
			const row = seen(el) ? clickable(el, r, s, role) : null;
			block(() => {
				for (const cell of Array.from(el.children)) {
					kids(cell);
					push('|', y);
				}
				if (row) push(linkLabel('row', '', ref(el), states(el)), y);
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

	/**
	 * A modal hides the rest of the page from the user: it comes first. Modal means aria-modal,
	 * an open modal <dialog>, or a dialog-like fixed overlay over the middle of the screen (a
	 * cookie wall, a popup without ARIA); not any role=dialog (a filters sidebar is one).
	 */
	function findModal(): Element | null {
		const candidates: Element[] = [];
		for (const d of document.querySelectorAll('dialog[open], [aria-modal=true]')) {
			let open = d.getAttribute('aria-modal') === 'true';
			try {
				open ||= d.matches(':modal');
			} catch {
				// older engines
			}
			if (open) candidates.push(d);
		}
		const hit = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
		let overlay: Element | null = null;
		for (
			let a = hit;
			a && a !== document.body && a !== document.documentElement;
			a = a.parentElement
		)
			if (style(a).position === 'fixed') overlay = a;
		if (overlay && hit) {
			const dialogLike = (e: Element) =>
				/^(dialog|alertdialog)$/.test(e.getAttribute('role') || '') ||
				e.tagName === 'DIALOG' ||
				/modal|dialog|popup|overlay|consent|cookie|lightbox|interstitial/i.test(
					`${e.id} ${e.getAttribute('class') || ''}`
				);
			let looks = !!overlay.querySelector('[role=dialog], [role=alertdialog], dialog');
			for (let a: Element | null = hit; a && !looks; a = a.parentElement) {
				looks = dialogLike(a);
				if (a === overlay) break;
			}
			// An app whose whole page sits in a fixed shell is not a modal
			const app =
				(scroller && overlay.contains(scroller)) || overlay.querySelector('main, [role=main]');
			if (looks && !app) candidates.push(overlay);
		}
		return (
			candidates.find((d) => {
				const r = d.getBoundingClientRect();
				return !hiddenSubtree(d) && seen(d) && r.width > 100 && r.height > 50 && !!visibleText(d);
			}) ?? null
		);
	}
	modal = findModal();
	if (modal) {
		inModal = true;
		const before = lines.length;
		walk(modal);
		flush();
		if (!lines[before]?.t.startsWith('[dialog')) wrapDialog(before, modal);
		add({ t: '--- page behind the dialog ---', y: -1 });
		inModal = false;
		modalDone = true;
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
	sliderLabel,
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
 * modal dialog always comes first; pinned lines (fixed headers and banners, stuck sticky
 * panels) only in the first chunk, so they are not repeated in every chunk.
 *
 * Lines come screen by screen, in page order within each screen: a right column visible on
 * the first screen comes before the fold, not after everything on the left. `--- fold ---`
 * marks the end of the screen at `start`, across all columns.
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
	const inRange = (line: ViewLine) => line.y >= start && line.y < end;
	const pinned = first ? lines.filter((line) => !line.dialog && line.pinned && inRange(line)) : [];
	const budget = maxChars - size(dialog) - size(pinned);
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
	const screen = (line: ViewLine) =>
		line.pinned ? 0 : Math.max(0, Math.floor((line.y - start) / vh));
	const body = lines
		.filter((line) => !line.dialog && (line.pinned ? first && inRange(line) : inRange(line)))
		.map((line, index) => ({ line, index, screen: screen(line) }))
		.sort((a, b) => a.screen - b.screen || a.index - b.index);
	const shown = dialog.map((line) => line.t);
	let fold = false;
	for (const { line, screen: at } of body) {
		if (!fold && at > 0) {
			fold = true;
			shown.push('--- fold ---');
		}
		shown.push(line.t);
	}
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
	const alone = /^\[(?!\w+ ")([^[\]]+?) (?:f\d+)?e\d+\](?: ×(\d+))?$/;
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

/** What the audit script shows about a ref (read-only) */
export type RefInfo = {
	ref: string;
	tag: string;
	role: string;
	attrs: string;
	display: string;
	visibility: string;
	opacity: string;
	overflow: string;
	position: string;
	cursor: string;
	box: { x: number; y: number; width: number; height: number } | null;
	visible: boolean;
	/** What is at the element's centre when it is not the element (covered by …) */
	covering: string | null;
};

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
			lines: collapseRepeats(lines.map((line) => ({ ...line, t: redact(line.t, secrets) }))),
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

	/** Read-only facts about refs of the tab's views (the audit script's inspect table) */
	inspectRefs(page: Page, refs: string[]): Promise<RefInfo[]> {
		return this.#exclusive(page, async () => {
			const out: RefInfo[] = [];
			for (const ref of refs) {
				const element = await this.#resolve(page, ref).catch(() => null);
				if (!element) continue;
				const info = await withDeadline(element.evaluate(describeElement), 3000);
				void element.dispose().catch(() => {});
				if (info) out.push({ ref, ...info });
			}
			return out;
		});
	}

	/**
	 * Visible clickable elements of the main frame that no ref of the tab's views covers (an
	 * element or one of its ancestors with a ref): what the agent could not act on.
	 */
	unreffed(page: Page): Promise<{ tag: string; text: string; why: string; box: Mark }[]> {
		return this.#exclusive(page, async () => {
			const entry = this.#tab(page).frames.get(0);
			if (!entry || entry.frame.isDetached()) return [];
			return (await withDeadline(entry.state.evaluate(findUnreffed), EXTRACT_TIMEOUT_MS)) ?? [];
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

/** Runs in the frame: read-only facts about an element (the audit script's inspect table) */
function describeElement(el: Element): Omit<RefInfo, 'ref'> {
	const cs = getComputedStyle(el);
	const r = el.getBoundingClientRect();
	const attrs = [...el.attributes]
		.filter((a) =>
			/^(id|class|href|type|name|role|tabindex|aria-[\w-]+|jsaction|onclick|alt|title)$/.test(
				a.name
			)
		)
		.map((a) => `${a.name}="${a.value.slice(0, 60)}"`)
		.join(' ');
	let covering: string | null = null;
	const x = r.left + r.width / 2;
	const y = r.top + r.height / 2;
	if (r.width > 0 && r.height > 0 && x >= 0 && y >= 0 && x < innerWidth && y < innerHeight) {
		const hit = (el.getRootNode() as Document | ShadowRoot).elementFromPoint(x, y);
		if (hit && hit !== el && !el.contains(hit)) {
			const label = hit.getAttribute('aria-label') || (hit as HTMLElement).innerText || '';
			covering = `${hit.tagName.toLowerCase()}${hit.getAttribute('role') ? `[role=${hit.getAttribute('role')}]` : ''} "${label.replace(/\s+/g, ' ').trim().slice(0, 40)}"`;
		}
	}
	return {
		tag: el.tagName.toLowerCase(),
		role: el.getAttribute('role') || '',
		attrs,
		display: cs.display,
		visibility: cs.visibility,
		opacity: cs.opacity,
		overflow: `${cs.overflowX}/${cs.overflowY}`,
		position: cs.position,
		cursor: cs.cursor,
		box: r.width || r.height ? { x: r.left, y: r.top, width: r.width, height: r.height } : null,
		visible:
			r.width >= 2 &&
			r.height >= 2 &&
			(!el.checkVisibility ||
				el.checkVisibility({ opacityProperty: true, visibilityProperty: true })),
		covering
	};
}

/** Runs in the main frame: visible clickable elements on screen that no ref covers */
function findUnreffed(s: ViewState): { tag: string; text: string; why: string; box: Mark }[] {
	const out: { tag: string; text: string; why: string; box: Mark }[] = [];
	const covered = (el: Element) => {
		for (
			let a: Element | null = el;
			a;
			a = a.assignedSlot ?? a.parentElement ?? ((a.getRootNode() as ShadowRoot).host || null)
		)
			if (s.ids.has(a)) return true;
		return false;
	};
	const ROLES = /^(button|link|checkbox|radio|switch|tab|menuitem|option|combobox|textbox|slider)$/;
	for (const el of document.querySelectorAll('body *')) {
		const cs = getComputedStyle(el);
		const tabindex = el.getAttribute('tabindex');
		const why =
			/^(A|BUTTON|SELECT|TEXTAREA)$/.test(el.tagName) &&
			(el.tagName !== 'A' || el.hasAttribute('href'))
				? el.tagName.toLowerCase()
				: el.tagName === 'INPUT' && (el as HTMLInputElement).type !== 'hidden'
					? 'input'
					: ROLES.test(el.getAttribute('role') || '')
						? `role=${el.getAttribute('role')}`
						: el.hasAttribute('onclick')
							? 'onclick'
							: /click/.test(el.getAttribute('jsaction') || '')
								? 'jsaction'
								: tabindex !== null && Number(tabindex) >= 0
									? 'tabindex'
									: cs.cursor === 'pointer' &&
										  (!el.parentElement || getComputedStyle(el.parentElement).cursor !== 'pointer')
										? 'cursor:pointer'
										: '';
		if (!why || /^I?FRAME$/.test(el.tagName)) continue;
		const r = el.getBoundingClientRect();
		if (
			r.width < 4 ||
			r.height < 4 ||
			r.bottom <= 0 ||
			r.top >= innerHeight ||
			r.right <= 0 ||
			r.left >= innerWidth
		)
			continue;
		if (
			el.checkVisibility &&
			!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
		)
			continue;
		// Covered by something else at its centre: not reachable either
		const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
		if (!hit || (hit !== el && !el.contains(hit) && !hit.contains(el))) continue;
		if (covered(el)) continue;
		// A ref inside it (a card's own link) covers it too
		if ([...el.querySelectorAll('*')].some((child) => s.ids.has(child))) continue;
		out.push({
			tag: el.tagName.toLowerCase(),
			text: ((el as HTMLElement).innerText || el.getAttribute('aria-label') || '')
				.replace(/\s+/g, ' ')
				.trim()
				.slice(0, 60),
			why,
			box: { ref: '', x: r.left, y: r.top, width: r.width, height: r.height }
		});
		if (out.length >= 200) break;
	}
	return out;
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
