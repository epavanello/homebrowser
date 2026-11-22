/**
 * The page view: what is actually rendered on screen, as short pseudo-markdown with refs on
 * interactive elements. It replaces both the accessibility snapshot (30–46k characters on a
 * search results page, mostly tracking URLs and wrapper nodes) and the page's innerText (compact
 * but with nothing to act on).
 *
 * It only uses generic web patterns: CSS and layout for what is visible, standard HTML and ARIA
 * for what things are and what they are called. No site, framework or class name is special
 * here; what one site needs belongs in a plugin. Simple and sometimes imprecise beats precise
 * and fragile: the agent copes with the rest.
 *
 * - `extract` runs inside each frame, in patchright's isolated world (the page's own scripts
 *   cannot see it), and walks the rendered DOM (open shadow roots and slots included). Each
 *   output line carries its top in document coordinates.
 * - Refs (`e12`, `f1e3` in the first iframe) are kept in a state object that lives in that same
 *   isolated world (`ViewState`), reached through a handle the daemon holds: the DOM is never
 *   marked. The daemon's side (frames, chunks, find, refs) is in `views.ts`.
 *
 * The extractor in order: the scroller, visibility, text, names, output lines, rendering (fields,
 * links, buttons, clickable boxes, the walk), the modal first and then the page.
 */

// ─── Formatting helpers (pure; also injected into the page, so self-contained) ───────────────

/**
 * How a link's URL is shown: host + path for other sites (no query string, long paths cut),
 * the path alone for the same site (which the view then leaves out), '' for what is not a web
 * page. A redirector that carries its target in a parameter shows the target.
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
		if (inner && /^https?:\/\//.test(inner) && /\/(url|redirect|out|link)/.test(url.pathname)) {
			return shortUrl(inner, base);
		}
	}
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
	/** An anchor on this very page */
	samePage: boolean;
	/** The link is its block's main content, not a few words inside running text */
	standalone: boolean;
	/** The same href was shown earlier in this view */
	shown: boolean;
	/** It points at an image (galleries) */
	image: boolean;
}): string {
	if (!link.full || link.image || link.shown || link.samePage || link.full.startsWith('/'))
		return '';
	return link.standalone ? link.full : link.full.split('/')[0]!;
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

/**
 * One line of the view: text, top in document px, the top of its block when that is higher (a
 * card, a comment: chunks keep it whole), pinned (fixed, stuck sticky: 1 a bar at the top of
 * the screen, 2 at the bottom, 3 a side panel), in the modal, an iframe's place (`fr`, `h`)
 */
export type RawLine = {
	t: string;
	y: number;
	b?: number;
	p?: 1 | 2 | 3;
	d?: 1;
	fr?: number;
	h?: number;
};

/**
 * `scrollY` and `vh` are those of the page's scroller: the window, or (when the window does not
 * scroll) the element that does, like an app's main pane; `box` is where to wheel over it.
 */
export type Extracted = {
	lines: RawLine[];
	vh: number;
	vw: number;
	scrollY: number;
	box: { x: number; y: number };
	/** A feed: more may appear below when scrolled */
	loads?: boolean;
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

export type ExtractArg = {
	prev: ViewState | null;
	base: number;
	/** `f1` inside the first iframe, '' in the page itself */
	prefix: string;
	/** Fields whose value is never shown */
	secret: string;
	/** A payment provider's frame: no field value is shown */
	allSecret: boolean;
};

type Rect = { left: number; top: number; right: number; bottom: number };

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
	const out: Extracted = {
		lines,
		vh: innerHeight,
		vw: innerWidth,
		scrollY,
		box: { x: innerWidth / 2, y: innerHeight / 2 }
	};
	state.out = out;
	if (!document.body) return state;

	// ── Basics ──
	const SKIP =
		/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|HEAD|META|LINK|CANVAS|VIDEO|AUDIO|PICTURE|SOURCE|TRACK|MAP|OBJECT|EMBED|svg)$/;
	const styles = new Map<Element, CSSStyleDeclaration>();
	const style = (el: Element) => {
		let s = styles.get(el);
		if (!s) styles.set(el, (s = getComputedStyle(el)));
		return s;
	};
	/** Whitespace collapsed; invisible formatting (bidi, zero-width, BOM) and icon-font glyphs go */
	const clean = (text: string | null | undefined) =>
		(text || '')
			.replace(/[\u200b-\u200f\u2066-\u2069\ufeff\ue000-\uf8ff]/g, '')
			.replace(/\s+/g, ' ')
			.trim();
	/** The parent as drawn: a slotted element's slot, a shadow root's host */
	const up = (el: Element): Element | null =>
		el.assignedSlot ?? el.parentElement ?? ((el.getRootNode() as ShadowRoot).host || null);
	/** Children as drawn: a shadow root's, a slot's assigned nodes */
	const children = (el: Element): Node[] => {
		if (el.shadowRoot) return Array.from(el.shadowRoot.childNodes);
		if (el.tagName === 'SLOT') {
			const assigned = (el as HTMLSlotElement).assignedNodes({ flatten: true });
			if (assigned.length) return assigned;
		}
		return Array.from(el.childNodes);
	};
	/** `inner` is `outer` or inside it, through shadow roots and slots */
	const within = (outer: Element, inner: Element | null) => {
		for (let a = inner; a; a = up(a)) if (a === outer) return true;
		return false;
	};
	const area = (r: Rect) => Math.max(0, r.right - r.left) * Math.max(0, r.bottom - r.top);
	const overlap = (a: Rect, b: Rect) =>
		area({
			left: Math.max(a.left, b.left),
			top: Math.max(a.top, b.top),
			right: Math.min(a.right, b.right),
			bottom: Math.min(a.bottom, b.bottom)
		});
	const range = document.createRange();

	// ── The scroller: the window, or (app shells) the largest element that scrolls ──
	let scroller: Element | null = null;
	if ((document.scrollingElement || document.documentElement).scrollHeight <= innerHeight + 2) {
		let best = (innerWidth * innerHeight) / 4;
		for (const el of document.querySelectorAll('body, body *')) {
			if (el.scrollHeight <= el.clientHeight + 2 || el.clientHeight < innerHeight / 3) continue;
			if (!/^(auto|scroll)$/.test(style(el).overflowY)) continue;
			if (el.clientWidth * el.clientHeight > best) {
				best = el.clientWidth * el.clientHeight;
				scroller = el;
			}
		}
	}
	state.scroller = scroller;
	/** Document y = viewport y + yBase (in the scroller's content when there is one) */
	let yBase = scrollY;
	if (scroller) {
		const box = scroller.getBoundingClientRect();
		yBase = scroller.scrollTop - box.top;
		out.vh = scroller.clientHeight;
		out.scrollY = scroller.scrollTop;
		out.box = {
			x: Math.min(innerWidth - 1, Math.max(0, box.left + box.width / 2)),
			y: Math.min(innerHeight - 1, Math.max(0, box.top + box.height / 2))
		};
	}
	// What is right of the viewport is only on the page if the page scrolls sideways
	const sideways = [document.documentElement, document.body].every(
		(el) => !/^(hidden|clip)$/.test(style(el).overflowX)
	);
	const docW = sideways ? Math.max(document.documentElement.scrollWidth, innerWidth) : innerWidth;

	// ── Visibility: what a sighted user can actually see ──
	type Clip = { l: number; t: number; r: number; b: number } | null;
	const clips = new Map<Element, Clip>();
	/** The area an element can paint into, after clipping ancestors (overflow, clip-path) */
	function clipRect(el: Element | null): Clip {
		if (!el || el === document.documentElement || el === document.body) return null;
		const cached = clips.get(el);
		if (cached !== undefined) return cached;
		const s = style(el);
		let rect = s.position === 'fixed' ? null : clipRect(up(el));
		const clipped = (overflow: string) => /^(hidden|clip)$/.test(overflow) || s.clipPath !== 'none';
		if (clipped(s.overflowX) || clipped(s.overflowY)) {
			const r = el.getBoundingClientRect();
			const own = {
				l: clipped(s.overflowX) ? r.left : -1e9,
				r: clipped(s.overflowX) ? r.right : 1e9,
				t: clipped(s.overflowY) ? r.top : -1e9,
				b: clipped(s.overflowY) ? r.bottom : 1e9
			};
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
	/** A box of at least 2×2 px, on the page and not clipped away (sr-only text, carousels) */
	function boxVisible(r: Rect, el: Element): boolean {
		if (r.right - r.left < 2 || r.bottom - r.top < 2) return false;
		if (r.right + scrollX <= 0 || r.bottom + yBase <= 0 || r.left + scrollX >= docW) return false;
		const c = clipRect(el);
		return !(
			c &&
			(r.right <= c.l + 1 || r.left >= c.r - 1 || r.bottom <= c.t + 1 || r.top >= c.b - 1)
		);
	}
	/**
	 * Not rendered at all. aria-hidden is not in here: it hides from screen readers, not from
	 * the eye (sites draw visible text inside it next to a 1px copy for screen readers).
	 */
	function hiddenSubtree(el: Element): boolean {
		const html = el as HTMLElement;
		if (html.hidden || html.inert) return true;
		const s = style(el);
		if (s.display === 'contents') return false;
		if (s.display === 'none' || s.contentVisibility === 'hidden' || Number(s.opacity) === 0)
			return true;
		return s.clip === 'rect(0px, 0px, 0px, 0px)' || /inset\(50%\)/.test(s.clipPath);
	}
	const seen = (el: Element) => !/^(hidden|collapse)$/.test(style(el).visibility);
	/**
	 * A control is there to see: visible itself or through a child (visibility can be turned back
	 * on inside), and not off screen (an off-canvas menu slid away)
	 */
	const onScreen = (el: Element, r: DOMRect) =>
		(seen(el) || [...el.querySelectorAll('*')].some(seen)) &&
		(r.width < 2 || r.height < 2 || boxVisible(r, el));
	/** An icon font's ligature ("shopping_cart" drawn as a cart): not text anyone reads */
	const iconGlyph = (parent: Element, text: string) =>
		/^[a-z][a-z0-9_]{1,30}$/.test(text) &&
		/icon|symbol|glyph|awesome/i.test(style(parent).fontFamily);

	// ── Text: what a sighted user reads ──
	/** Struck-through text (an old price) reads `~~559,00 €~~`; decoration comes from ancestors */
	function struck(el: Element, text: string): string {
		for (let a: Element | null = el, depth = 0; a && depth < 4; a = a.parentElement, depth++) {
			if (style(a).textDecorationLine.includes('line-through')) return `~~${text}~~`;
		}
		return text;
	}
	/**
	 * A value drawn in pieces for the eye inside aria-hidden ("495", a raised "00") next to its
	 * 1px copy for screen readers ("495,00 €"): the copy, which reads right
	 */
	function srCopy(el: Element): string | null {
		if (el.getAttribute('aria-hidden') !== 'true' || !el.parentElement) return null;
		const digits = (text: string | null) => (text || '').replace(/\D/g, '');
		const shown = digits(el.textContent);
		if (!shown) return null;
		for (const sibling of el.parentElement.children) {
			const r = sibling.getBoundingClientRect();
			if (sibling === el || r.width > 2 || r.height > 2) continue;
			const copy = clean(sibling.textContent);
			if (copy && copy.length <= 40 && digits(copy) === shown) return copy;
		}
		return null;
	}
	/** The nearest ancestor (up to `top`) that is not inline: text in another one is apart */
	const blockOf = (el: Element, top: Element) => {
		let node: Element = el;
		while (node !== top && /^(inline|contents)$/.test(style(node).display)) node = up(node) ?? top;
		return node;
	};
	/**
	 * The visible text inside el (innerText also returns sr-only and clipped text), leaving out
	 * what is inside `skip` (a card's own controls, listed after it). Blocks stacked inside it
	 * (a title over its price) are joined with ' · '.
	 */
	function visibleText(el: Element, skip?: Set<Element>): string {
		let text = '';
		let last: { block: Element | null; right: number; top: number; bottom: number } = {
			block: null,
			right: -1e9,
			top: 0,
			bottom: -1e9
		};
		/** Adds a piece drawn in `rect` inside `owner`: apart from the last one when it is */
		const piece = (raw: string, owner: Element, r: DOMRect) => {
			const block = blockOf(owner, el);
			const stacked = r.top >= last.bottom - 1 || r.bottom <= last.top + 1;
			const sep =
				text && last.block && block !== last.block
					? stacked
						? ' · '
						: ' '
					: /^\s/.test(raw) || r.left - last.right > 3
						? ' '
						: '';
			text += sep + struck(owner, raw.trim()) + (/\s$/.test(raw) ? ' ' : '');
			last = { block, right: r.right, top: r.top, bottom: r.bottom };
		};
		const visit = (node: Node, top: boolean): void => {
			if (node.nodeType === 3) {
				const p = node.parentElement;
				const raw = node.textContent || '';
				if (!p || !raw.trim() || iconGlyph(p, raw.trim())) return;
				range.selectNodeContents(node);
				const r = range.getBoundingClientRect();
				if (boxVisible(r, p)) piece(raw, p, r);
				return;
			}
			if (node.nodeType !== 1) return;
			const a = node as Element;
			if (SKIP.test(a.tagName) || (!top && skip?.has(a)) || hiddenSubtree(a) || !seen(a)) return;
			const copy = top ? null : srCopy(a);
			const r = a.getBoundingClientRect();
			if (copy) return piece(` ${copy} `, a, r);
			const s = style(a);
			const empty = r.width < 2 || r.height < 2;
			if (s.display !== 'contents' && empty && (s.overflowX !== 'visible' || !a.children.length))
				return;
			for (const child of children(a)) visit(child, false);
		};
		visit(el, true);
		return clean(text);
	}

	// ── Names ──
	const byIds = (el: Element, attr: string) =>
		clean(
			(el.getAttribute(attr) || '')
				.split(/\s+/)
				.filter(Boolean)
				.map((id) => {
					const root = el.getRootNode() as Document | ShadowRoot;
					return (root.getElementById?.(id) as HTMLElement | null)?.innerText || '';
				})
				.join(' ')
		);
	/** A field's label: aria-label, aria-labelledby, what its <label> shows, title */
	function labelOf(el: Element): string {
		const aria = clean(el.getAttribute('aria-label')) || byIds(el, 'aria-labelledby');
		if (aria) return aria;
		const labels = [...((el as HTMLInputElement).labels ?? [])];
		const shown = clean(labels.map((l) => visibleText(l)).join(' '));
		return (
			shown || clean(labels.map((l) => l.innerText).join(' ')) || clean(el.getAttribute('title'))
		);
	}
	/**
	 * A control's name: its visible text, else aria-label/labelledby, an image's alt (`image`:
	 * a thumbnail), the screen-reader text of an icon-only control, its title. Never a
	 * checkbox's "on" value.
	 */
	function nameInfo(el: Element, skip?: Set<Element>): { name: string; image: boolean } {
		const text = visibleText(el, skip);
		const aria = clean(el.getAttribute('aria-label')) || byIds(el, 'aria-labelledby');
		// A lone "+" or a logo's ".it" says less than the label the site gives it
		if (text && !(aria && aria.length <= 100 && text.replace(/[^\p{L}\p{N}]/gu, '').length <= 3))
			return { name: text, image: false };
		if (aria || text) return { name: aria || text, image: false };
		const alt = [...el.querySelectorAll('img[alt], svg[aria-label], [role=img][aria-label]')]
			.map((img) => clean(img.getAttribute('alt') || img.getAttribute('aria-label')))
			.find(Boolean);
		if (alt) return { name: alt, image: true };
		const toggle = /^(checkbox|radio|switch)$/.test(
			el.getAttribute('role') || (el as HTMLInputElement).type || ''
		);
		const name =
			clean((el as HTMLElement).innerText) ||
			clean(el.shadowRoot?.textContent) ||
			clean(el.querySelector('svg title')?.textContent) ||
			(toggle ? '' : clean((el as HTMLInputElement).value)) ||
			clean(el.getAttribute('title'));
		return { name, image: false };
	}
	const nameOf = (el: Element) => nameInfo(el).name;
	/** What an unnamed icon button does, from words in its (or its icon's) classes, ids, sprite */
	const ICON_WORDS =
		/(close|menu|search|cart|basket|account|user|profile|login|minus|plus|next|prev|back|share|like|favou?rite|wishlist|heart|settings|filter|sort|play|pause|delete|remove|edit|more|chat|comment|help|notification|bell|language|expand|collapse|download|upload|copy|zoom|fullscreen|mute)/i;
	function iconHint(el: Element): string {
		const hints = (a: Element) =>
			['class', 'id', 'data-testid', 'name', 'data-action', 'href', 'xlink:href', 'src']
				.map((attr) => a.getAttribute(attr) || '')
				.join(' ');
		const icons = [...el.querySelectorAll('svg, use, i, img, [class*=icon]')].slice(0, 4);
		for (const a of [el, ...icons]) {
			const word = ICON_WORDS.exec(hints(a))?.[1];
			if (word) return word.toLowerCase();
		}
		return '';
	}
	/** An unlabelled checkbox: the short text right next to it, if no other control is there */
	function nearbyText(el: Element): string {
		for (let a = el.parentElement, depth = 0; a && depth < 2; a = a.parentElement, depth++) {
			if ([...a.querySelectorAll('input, select, textarea, button')].some((c) => c !== el))
				return '';
			const text = visibleText(a);
			if (text) return text.length <= 80 ? text : '';
		}
		return '';
	}

	// ── Output: lines of text and controls ──
	let line = '';
	let lineY = 0;
	let linePinned = false;
	let linePlace: 1 | 2 | 3 = 3;
	let lineUnit: number | null = null;
	/** A prefix for the next line ('## ', '- ') */
	let pending = '';
	/** The previous text ended without whitespace: the next one joins it directly */
	let glue = false;
	/** Where the previous text ended on screen */
	let lastText = { right: -1e9, top: 0, bottom: 0 };
	/** Inside position:fixed, or a sticky box stuck to the screen */
	let pinned = 0;
	/** The outermost pinned box, and where: 1 a bar at the top, 2 at the bottom, 3 elsewhere */
	let pinRoot: Element | null = null;
	let pinPlace: 1 | 2 | 3 = 3;
	/** Top of the block the output is in (the outermost under 3/4 of a screen: a card) */
	let unit: number | null = null;
	const unitMax = out.vh * 0.75;
	let inModal = false;
	/** Inside a dialog: its parts off screen are kept (it may scroll on its own to them) */
	let inDialog = 0;
	/** Inside the scroller (always, without one): elsewhere is on screen whatever the scroll */
	let inScroller = scroller ? 0 : 1;
	/** The modal: rendered first, skipped in the page behind it */
	let modal: Element | null = null;
	let modalDone = false;
	/** Inside nav/header/footer: links show no URL, list items share a line */
	let chrome = 0;
	const shortRepeat = repeatShortener();

	const add = (entry: RawLine) => {
		if (linePinned) entry.p = linePlace;
		else if (!inModal && lineUnit !== null && lineUnit < entry.y - 1) entry.b = lineUnit;
		if (inModal) entry.d = 1;
		lines.push(entry);
	};
	/** The name of the control a line ends with (`[button "Accept" e3]`, `[Accept → x.com e3]`) */
	const lastControl = (t: string) => {
		const match =
			/\[(?:(?:button|option|tab|menuitem) "([^"]*)"|([^[\]"]+?)(?: → \S+)?) (?:f\d+)?e\d+[^\]]*\]$/.exec(
				t
			);
		return match ? (match[1] ?? match[2] ?? '') : '';
	};
	/** Ends the current line: separators tidied, a control's own name said once */
	function flush(): void {
		let t = line
			.replace(/\s+/g, ' ')
			.replace(/(\s*·\s*){2,}/g, ' · ')
			.trim()
			.replace(/^(· ?)+|( ?·)+$/g, '')
			.trim();
		line = '';
		// A control followed by its own name again ("[Earn 749 credits e3] Earn 749 credits")
		t = t
			.replace(/(\[([^[\]]+?)(?: → \S+)? (?:f\d+)?e\d+[^\]]*\]) \2(?=$|\s*[[(·|])/g, '$1')
			.replace(
				/(\[(?:button|option|tab|menuitem) "([^"]+)" (?:f\d+)?e\d+[^\]]*\]) \2(?=$|\s*[[(·|])/g,
				'$1'
			)
			.replace(/([[(][x ][\])] (.+?) (?:f\d+)?e\d+(?: [a-z]+)*) \2(?=$|\s*[[(·|])/g, '$1');
		if (!t || /^[-·|•,.;:]+$/.test(t)) return;
		// A control's own label drawn under it (an input labelled by the span it sits on)
		const before = lines[lines.length - 1];
		if (
			!t.includes('[') &&
			!pending &&
			before &&
			!before.d === !inModal &&
			lastControl(before.t) === t
		)
			return;
		t = pending + t;
		pending = '';
		if (before?.t !== t) add({ t, y: lineY });
	}
	/** Adds text to the current line; `joinable`: glued to the previous text if that ended so */
	function push(text: string, y: number, joinable = false): void {
		if (!text) return;
		if (!line) {
			lineY = y;
			linePinned = pinned > 0 || inScroller === 0;
			linePlace = pinned > 0 ? pinPlace : 3;
			lineUnit = unit;
		}
		if (line && !/\s$/.test(line) && !(joinable && glue) && !/^[,.;:!?)]/.test(text)) line += ' ';
		line += text;
		glue = false;
	}
	/** What `fn` outputs on lines of its own, the first with `prefix` */
	function block(fn: () => void, prefix = ''): void {
		flush();
		if (prefix) pending = prefix;
		fn();
		flush();
		if (pending === prefix) pending = '';
	}
	/** The visible text right before a field that carries the same label: said once */
	function dropEcho(label: string): void {
		if (!label) return;
		const same = (t: string) => t === label || t === label + ':';
		const current = line.replace(/\s+/g, ' ').trim();
		if (current) {
			if (same(current)) line = '';
			else if (current.endsWith(' ' + label)) line = current.slice(0, -label.length);
			return;
		}
		// Said on the lines right before it, whole or in its stacked parts ("X2D · One year …")
		const parts = label.split(' · ');
		const tail = lines.slice(-parts.length);
		const echoed = (other: RawLine, i: number) =>
			other.fr === undefined &&
			!/[[#]/.test(other.t) &&
			(parts.length > 1 ? other.t === parts[i] : same(other.t));
		if (!pending && tail.length === parts.length && tail.every(echoed)) lines.splice(-parts.length);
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
	/** ARIA and native states, as words after the ref */
	function states(el: Element): string {
		const a = (name: string) => el.getAttribute(name);
		const control = el as HTMLInputElement;
		const out: string[] = [];
		if (control.disabled || a('aria-disabled') === 'true') out.push('disabled');
		if (a('aria-expanded') === 'true') out.push('expanded');
		if (a('aria-expanded') === 'false') out.push('collapsed');
		if (a('aria-pressed') === 'true') out.push('pressed');
		// Checkboxes and radios show it as [x] / (x)
		if (a('aria-checked') === 'true' && !isToggle(el)) out.push('checked');
		if (a('aria-selected') === 'true') out.push('selected');
		if (a('aria-current') && a('aria-current') !== 'false') out.push('current');
		if (control.required || a('aria-required') === 'true') out.push('required');
		let invalid = a('aria-invalid') === 'true';
		try {
			invalid ||= el.matches(':user-invalid');
		} catch {
			// older engines
		}
		if (invalid) out.push('invalid');
		return out.length ? ' ' + out.join(' ') : '';
	}
	const isToggle = (el: Element) =>
		/^(checkbox|radio|switch)$/.test(
			el.getAttribute('role') || (el.tagName === 'INPUT' ? (el as HTMLInputElement).type : '')
		);
	const isRadio = (el: Element) =>
		(el.tagName === 'INPUT' && (el as HTMLInputElement).type === 'radio') ||
		/^(radio|menuitemradio)$/.test(el.getAttribute('role') || '');
	const toggleBox = (el: Element, on: boolean) =>
		isRadio(el) ? (on ? '(x)' : '( )') : on ? '[x]' : '[ ]';
	/** `[x] name e5`: a checkbox, radio or switch, named by `name` */
	const toggleLine = (control: Element, target: Element, name: string) => {
		const on =
			(control as HTMLInputElement).checked || control.getAttribute('aria-checked') === 'true';
		return `${toggleBox(control, on)} ${name || '(no label)'} ${ref(target)}${states(control)}`;
	};

	// ── Rendering: form fields ──
	const TEXT_TYPES = /^(email|password|tel|number|date|time|url|datetime-local|month)$/;
	/** A field as one bracketed item; the visible label right before it is not repeated */
	function field(el: Element, role: string): string {
		const input = el as HTMLInputElement;
		const tag = el.tagName;
		const type = tag === 'INPUT' ? input.type : (el.getAttribute('type') || '').toLowerCase();
		const label = labelOf(el);
		if (isToggle(el)) {
			const name = label || nameOf(el) || nearbyText(el);
			dropEcho(name);
			return toggleLine(el, el, name);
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
				ref(el),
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
				ref(el),
				states(el)
			);
		}
		if (/^(submit|button|reset|image)$/.test(type)) {
			const hint = iconHint(el);
			const name =
				(tag === 'INPUT' ? input.value : nameOf(el)) || label || (hint ? `(icon: ${hint})` : type);
			dropEcho(name);
			return `[button ${quote(name)} ${ref(el)}${states(el)}]`;
		}
		if (type === 'file') return `[file ${quote(label)} ${ref(el)}${states(el)}]`;
		const kind =
			role === 'combobox' || el.hasAttribute('aria-autocomplete') || el.hasAttribute('list')
				? 'combobox'
				: type === 'search' || role === 'searchbox'
					? 'search'
					: tag === 'TEXTAREA'
						? 'textarea'
						: TEXT_TYPES.test(type)
							? type
							: 'textbox';
		const raw = input.value ?? (el as HTMLElement).innerText ?? '';
		let secret = arg.allSecret || type === 'password';
		try {
			secret ||= el.matches(arg.secret);
		} catch {
			secret = true;
		}
		const placeholder = clean(
			el.getAttribute('placeholder') || el.getAttribute('aria-placeholder')
		);
		const shown = label || placeholder || clean(el.getAttribute('name'));
		dropEcho(shown);
		return fieldLabel({
			kind,
			label: shown,
			value: secret ? (raw ? '••••' : '') : clean(raw),
			placeholder,
			autocomplete: el.getAttribute('autocomplete') || '',
			ref: ref(el),
			states: states(el),
			description: byIds(el, 'aria-describedby') || byIds(el, 'aria-errormessage')
		});
	}
	/**
	 * A transparent radio, checkbox or select laid over the box the user sees (a variant card, a
	 * category menu drawn by a span): that box (the outermost it covers) shows as the control
	 */
	const overlays = new Map<Element, Element>();
	for (const control of document.querySelectorAll(
		'input[type=radio], input[type=checkbox], select'
	)) {
		if (Number(style(control).opacity) > 0.05 || (control as HTMLInputElement).disabled) continue;
		// A checkbox with role=button (a menu toggle) is a button: its label shows it
		if (control.tagName !== 'SELECT' && !isToggle(control)) continue;
		const r = control.getBoundingClientRect();
		if (r.width < 12 || r.height < 12) continue;
		let box: Element | null = null;
		for (let a = control.parentElement, depth = 0; a && depth < 4; a = a.parentElement, depth++) {
			const ar = a.getBoundingClientRect();
			if (overlap(r, ar) < 0.8 * area(ar)) break;
			box = a;
		}
		if (box && !overlays.has(box)) overlays.set(box, control);
	}
	/**
	 * A label with its checkbox or radio: one item. When the input is visually hidden (a custom
	 * checkbox, a variant pill), the label is what is seen and clicked, so it takes the ref.
	 * False: not such a label, render it as usual.
	 */
	function labelToggle(el: HTMLLabelElement, s: CSSStyleDeclaration, y: number): boolean {
		const control = el.control;
		if (!control || !/^(checkbox|radio)$/.test((control as HTMLInputElement).type)) return false;
		const hidden =
			!seen(control) ||
			hiddenSubtree(control) ||
			!boxVisible(control.getBoundingClientRect(), control);
		const inner = [...el.querySelectorAll('a[href], button')];
		const name = visibleText(el, new Set(inner)) || labelOf(control);
		// A visible checkbox elsewhere (`for=`) shows this label as its name already
		if (!hidden && !el.contains(control)) return !!name && labelOf(control).includes(name);
		const target = hidden ? el : control;
		// A checkbox with another role (role=button: a menu toggle) is what its role says
		const item = isToggle(control)
			? toggleLine(control, target, name)
			: `[button ${quote(shortRepeat(name || '(icon)'), 60)} ${ref(target)}${states(control)}]`;
		const show = () => {
			push(item, y);
			for (const child of inner) walk(child);
		};
		if (/^inline/.test(s.display)) show();
		else block(show);
		return true;
	}

	// ── Rendering: links, buttons, clickable boxes ──
	const CONTROLS =
		'a[href], button, input:not([type=hidden]), select, textarea, summary, [contenteditable=""], [contenteditable=true], [role=button], [role=link], [role=checkbox], [role=radio], [role=switch], [role=tab], [role=menuitem], [role=option], [role=combobox], [role=textbox], [role=slider]';
	/** The outermost controls inside el, through shadow roots and slots */
	function flatControls(el: Element): Element[] {
		const found: Element[] = [];
		let budget = 3000;
		const visit = (node: Element) => {
			for (const child of children(node)) {
				if (child.nodeType !== 1 || --budget < 0) continue;
				if ((child as Element).matches(CONTROLS)) found.push(child as Element);
				else visit(child as Element);
			}
		};
		visit(el);
		return found;
	}
	/** Links shown so far, by href and box */
	const shownLinks: { href: string; box: Rect; name: string }[] = [];
	const shownHrefs = new Set<string>();
	/** A card whose text names the link laid over it: not repeated after the link */
	let swallow: Element | null = null;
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
	/**
	 * One link drawn twice (an overlay over a card and the card's title link): the same page
	 * (query and fragment aside), one name inside the other, boxes overlapping. A comment count
	 * linking to the same post is a link of its own.
	 */
	function shownOver(href: string, box: Rect, name: string): boolean {
		const words = (text: string) =>
			text
				.toLowerCase()
				.replace(/[^\p{L}\p{N}]+/gu, ' ')
				.trim();
		const page = (url: string) => url.replace(/[?#].*$/, '').replace(/\/$/, '');
		// A count ("230" comments) is a link of its own
		if (!/\p{L}/u.test(name)) return false;
		const [here, mine] = [page(href), words(name)];
		return shownLinks.some((shown) => {
			if (page(shown.href) !== here) return false;
			const other = words(shown.name);
			if (!other.includes(mine) && !mine.includes(other)) return false;
			const both = overlap(shown.box, box);
			return both > 0 && both >= 0.6 * Math.min(area(shown.box), area(box));
		});
	}
	/** An empty link laid over a whole card (absolutely positioned): the card it covers */
	function coveredCard(el: Element): Element | null {
		if (!/^(absolute|fixed)$/.test(style(el).position)) return null;
		const box = boxOf(el);
		for (let c = el.parentElement, depth = 0; c && depth < 4; c = c.parentElement, depth++) {
			const r = c.getBoundingClientRect();
			if (area(r) > 0.3 * innerWidth * innerHeight) return null;
			if (area(r) > 100 && overlap(r, box) >= 0.8 * area(r)) return c;
		}
		return null;
	}
	/** The URL a link shows: none on this site, host only inside running text */
	function urlOf(el: Element, href: string, name: string): string {
		let parent = el.parentElement;
		while (parent && parent !== document.body && /^inline/.test(style(parent).display))
			parent = parent.parentElement;
		let samePage = false;
		try {
			const u = new URL(href, location.href);
			samePage = u.host === location.host && u.pathname === location.pathname;
		} catch {
			// not a URL
		}
		const url = linkUrl({
			full: shortUrl(href, location.href),
			samePage,
			standalone: !parent || clean((parent as HTMLElement).innerText).length <= name.length + 40,
			shown: shownHrefs.has(href),
			image: /\.(jpe?g|png|webp|gif|avif|svg)(\?|$)/i.test(el.getAttribute('href') || '')
		});
		if (url) shownHrefs.add(href);
		return url;
	}
	/** `[name → host/path e12]`; an empty link over a card is named by the card's text */
	function link(el: Element, r: DOMRect, y: number): void {
		if (!onScreen(el, r)) return;
		const href = (el as HTMLAnchorElement).href || '';
		let name = nameOf(el);
		const cover = visibleText(el) ? null : coveredCard(el);
		if (cover) {
			// Its text without its other controls (the title link to the same place is its text)
			const others = flatControls(cover).filter(
				(c) => !c.contains(el) && !(href && (c as HTMLAnchorElement).href === href)
			);
			name = visibleText(cover, new Set(others)) || name;
		}
		if (!name) {
			// A nameless wrapper around the real link; a picture without alt text
			if (el.querySelector('a[href]')) kids(el);
			else if (r.width >= 16 && r.height >= 16 && el.querySelector('img, svg, [role=img]'))
				push(linkLabel('(image)', shortUrl(href, location.href), ref(el), states(el)), y);
			return;
		}
		const box = boxOf(el);
		if (href && shownOver(href, box, name)) return;
		if (href) shownLinks.push({ href, box, name });
		if (cover) swallow = cover;
		// A filter link holding a checkbox or radio: its state
		const toggle = el.querySelector(
			'input[type=checkbox], input[type=radio], [role=checkbox], [role=radio]'
		);
		const text = toggle
			? toggleLine(toggle, el, name)
			: linkLabel(name, chrome ? '' : urlOf(el, href, name), ref(el), states(el));
		if (!chrome && (cover ?? el).querySelector('h1,h2,h3,h4,[role=heading]'))
			block(() => push(text, y), '## ');
		else push(text, y);
	}
	/** `[button "name" e5]` (or option, tab, menuitem); an icon-only one says what it hints */
	function button(el: Element, role: string, y: number): void {
		let name = nameOf(el);
		if (!name) {
			const hint = iconHint(el);
			name = hint ? `(icon: ${hint})` : '(icon)';
		}
		const kind = /^(option|tab)$/.test(role)
			? role
			: role.startsWith('menuitem')
				? 'menuitem'
				: 'button';
		push(`[${kind} ${quote(shortRepeat(name), 60)} ${ref(el)}${states(el)}]`, y);
	}
	const NOT_CLICKABLE =
		/^(LABEL|BODY|HTML|IFRAME|FRAME|VIDEO|FORM|TABLE|TBODY|THEAD|TFOOT|TD|TH|MAIN|NAV|HEADER|FOOTER|DIALOG|FIELDSET|OPTION|UL|OL|DL|IMG)$/;
	const CONTAINER_ROLES =
		/^(dialog|alertdialog|listbox|menu|menubar|tablist|tree|treegrid|grid|table|navigation|main|region|banner|contentinfo|form|search|toolbar|radiogroup|group|list|feed|log|tabpanel|application|document|article|presentation|none)$/;
	/** Pointer-cursor boxes too large to be one control: their children may be */
	const bigPointer = new WeakSet<Element>();
	/**
	 * A clickable element without a role: an onclick, a tabindex ≥ 0, or the outermost box with
	 * a pointer cursor. Only one with words of its own, no bigger than a card, not under
	 * something else, and not a wrapper around real controls (up to 3 small ones inside, like a
	 * "save" heart, are listed after it).
	 */
	function clickable(
		el: Element,
		r: DOMRect,
		s: CSSStyleDeclaration,
		role: string
	): { name: string; controls: Element[] } | null {
		if (NOT_CLICKABLE.test(el.tagName) || CONTAINER_ROLES.test(role) || !seen(el)) return null;
		const tabindex = Number(el.getAttribute('tabindex')?.trim() || -1);
		const pointer = s.cursor === 'pointer';
		if (!el.hasAttribute('onclick') && !(tabindex >= 0)) {
			const parent = el.parentElement;
			if (!pointer || (parent && style(parent).cursor === 'pointer' && !bigPointer.has(parent)))
				return null;
		}
		if (r.width * r.height > 0.3 * innerWidth * innerHeight || r.height > 0.6 * innerHeight) {
			if (pointer) bigPointer.add(el);
			return null;
		}
		if (r.width < 8 || r.height < 8) return null;
		const cx = r.left + r.width / 2;
		const cy = r.top + r.height / 2;
		if (cx >= 0 && cy >= 0 && cx < innerWidth && cy < innerHeight) {
			const hit = (el.getRootNode() as Document | ShadowRoot).elementFromPoint(cx, cy);
			if (hit && hit !== el && !el.contains(hit) && !hit.contains(el)) return null;
		}
		// A scrolling region (tabindex for the keyboard), a form, media
		if (/^(auto|scroll)$/.test(s.overflowY) && el.scrollHeight > el.clientHeight + 2) return null;
		if (el.querySelector('iframe, video, input:not([type=hidden]), select, textarea')) return null;
		const controls = flatControls(el);
		if (controls.length > 3 || controls.reduce((n, c) => n + visibleText(c).length, 0) > 25)
			return null;
		const skip = new Set(controls);
		const own =
			visibleText(el, skip) ||
			clean(el.getAttribute('aria-label')) ||
			clean(el.querySelector('img[alt]')?.getAttribute('alt'));
		// Nothing of its own, or a holder of controls with a number between them (votes)
		if (!own || own.length > 200 || (controls.length && own.length < 12)) return null;
		return { name: nameInfo(el, skip).name || own, controls };
	}
	/** A clickable card: a link-like item (long or stacked) or a button, then its own controls */
	function card(el: Element, y: number, found: { name: string; controls: Element[] }): void {
		const id = ref(el);
		const label =
			found.name.includes(' · ') || found.name.length > 50
				? linkLabel(found.name, '', id, states(el))
				: `[button ${quote(shortRepeat(found.name), 60)} ${id}${states(el)}]`;
		const render = () => {
			push(label, y);
			for (const control of found.controls) walk(control);
		};
		if (/^H[1-6]$/.test(el.tagName) || el.querySelector('h1,h2,h3,h4,h5,h6,[role=heading]'))
			block(render, '## ');
		else if (el.tagName === 'LI') block(render, '- ');
		else render();
	}

	// ── Rendering: the walk ──
	/** position:fixed, or sticky and stuck to the screen now: stays while scrolling */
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
	/**
	 * A part of a pinned box that is not on screen: above or below it (a stuck sidebar taller
	 * than the screen), or under something else (a sticky heading under the fixed header)
	 */
	function pinnedOff(el: Element, r: DOMRect): boolean {
		if (r.bottom <= 1 || r.top >= innerHeight - 1) return true;
		if (r.height > 120 || r.width < 2 || r.height < 2 || style(el).pointerEvents === 'none')
			return false;
		const x = Math.min(innerWidth - 1, Math.max(0, r.left + r.width / 2));
		const y = Math.min(innerHeight - 1, Math.max(0, r.top + r.height / 2));
		let hit = document.elementFromPoint(x, y);
		while (hit?.shadowRoot) {
			const inner = hit.shadowRoot.elementFromPoint(x, y);
			if (!inner || inner === hit) break;
			hit = inner;
		}
		return !!hit && !(pinRoot && within(pinRoot, hit)) && !within(hit, el) && !within(el, hit);
	}
	const kids = (el: Element) => {
		for (const child of children(el)) walk(child);
	};
	/** Visible text, joined to the line it continues */
	function text(node: Node): void {
		const parent = node.parentElement;
		if (!parent || !seen(parent) || swallow?.contains(node)) return;
		const raw = node.textContent || '';
		const t = clean(raw);
		if (!t) return;
		range.selectNodeContents(node);
		const r = range.getBoundingClientRect();
		if (!boxVisible(r, parent) || iconGlyph(parent, t)) return;
		if (pinned > 0 && !inModal && !inDialog && (r.bottom <= 1 || r.top >= innerHeight - 1)) return;
		// Apart on the same screen line (a margin between two spans): not one word
		const apart = r.left - lastText.right > 3 && r.top < lastText.bottom && r.bottom > lastText.top;
		push(struck(parent, t), r.top + yBase, !/^\s/.test(raw) && !apart);
		glue = !/\s$/.test(raw);
		lastText = { right: r.right, top: r.top, bottom: r.bottom };
	}
	/** Every node: pinned boxes and blocks tracked around `element` */
	function walk(node: Node): void {
		if (node.nodeType === 3) return text(node);
		if (node.nodeType !== 1) return;
		const el = node as Element;
		if ((el === modal && modalDone) || SKIP.test(el.tagName) || hiddenSubtree(el)) return;
		const stays = pinnedBox(el);
		const saved = { unit, pinRoot, pinPlace };
		if (stays && pinned === 0) {
			const r = el.getBoundingClientRect();
			const bar = r.width >= innerWidth * 0.6 || r.height <= 120;
			pinRoot = el;
			pinPlace =
				bar && r.top < innerHeight * 0.25
					? 1
					: bar && r.top + r.height / 2 > innerHeight * 0.6 && r.height < innerHeight / 2
						? 2
						: 3;
		} else if (unit === null && pinned === 0 && inScroller > 0) {
			const r = el.getBoundingClientRect();
			if (!/^(inline|contents)$/.test(style(el).display) && r.height >= 2 && r.height <= unitMax)
				unit = r.top + yBase;
		}
		if (stays) pinned++;
		if (el === scroller) inScroller++;
		element(el);
		if (el === scroller) inScroller--;
		if (stays) pinned--;
		({ unit, pinRoot, pinPlace } = saved);
	}
	/** Marks the lines from `before` on as a dialog's */
	function wrapDialog(before: number, el: Element): void {
		if (lines.length <= before) return;
		const like = (other: RawLine, t: string): RawLine => ({
			t,
			y: other.y,
			...(other.b !== undefined ? { b: other.b } : {}),
			...(other.p ? { p: other.p } : {}),
			...(other.d ? { d: 1 } : {})
		});
		lines.splice(before, 0, like(lines[before]!, `[dialog ${quote(labelOf(el), 60)}]`));
		lines.push(like(lines[lines.length - 1]!, '[/dialog]'));
	}
	/** One element, by what it is */
	function element(el: Element): void {
		const s = style(el);
		const tag = el.tagName;
		const role = el.getAttribute('role') || '';
		if (tag === 'BR') return flush();
		const r = el.getBoundingClientRect();
		const y = r.top + yBase;
		if (s.display !== 'contents') {
			// A 0-size box can still show overflowing children, unless it clips them
			const clipsKids = s.overflowX !== 'visible' || s.overflowY !== 'visible';
			const empty = r.width < 2 || r.height < 2;
			if (empty && (clipsKids || el.children.length === 0)) return;
			if (!empty && clipsKids && !boxVisible(r, el)) return;
			if (pinned > 0 && !inModal && !inDialog && !empty && pinnedOff(el, r)) return;
		}
		const copy = srCopy(el);
		if (copy && swallow?.contains(el)) return;
		if (copy) {
			push(struck(el, copy), y);
			lastText = { right: r.right, top: r.top, bottom: r.bottom };
			return;
		}
		// Frames: the daemon inlines each frame's own view here
		if (tag === 'IFRAME' || tag === 'FRAME') {
			if (!seen(el) || !boxVisible(r, el)) return;
			flush();
			state.frames.push(el);
			linePinned = pinned > 0 || inScroller === 0;
			linePlace = pinned > 0 ? pinPlace : 3;
			lineUnit = unit;
			add({ t: '', y, fr: state.frames.length - 1, h: r.height });
			return;
		}
		const over = overlays.get(el);
		if (over && seen(el)) {
			const show = () =>
				push(
					over.tagName === 'SELECT'
						? field(over, '')
						: toggleLine(over, over, visibleText(el) || labelOf(over)),
					y
				);
			if (/^inline/.test(s.display) && over.tagName !== 'SELECT') show();
			else block(show);
			return;
		}
		const fieldRole = /^(textbox|searchbox|combobox|checkbox|radio|switch|slider|spinbutton)$/.test(
			role
		);
		if (
			/^(INPUT|TEXTAREA|SELECT)$/.test(tag) ||
			(fieldRole && (isToggle(el) || !el.querySelector('input, textarea, select')))
		) {
			if ((el as HTMLInputElement).type === 'hidden' || !seen(el) || !boxVisible(r, el)) return;
			push(field(el, role), y);
			if (tag === 'SELECT') flush(); // its options end the line
			return;
		}
		if (tag === 'LABEL' && labelToggle(el as HTMLLabelElement, s, y)) return;
		if ((tag === 'A' && el.hasAttribute('href')) || role === 'link') return link(el, r, y);
		if (
			tag === 'BUTTON' ||
			tag === 'SUMMARY' ||
			/^(button|tab|menuitem|menuitemcheckbox|menuitemradio|option|treeitem)$/.test(role)
		) {
			if (onScreen(el, r)) button(el, role, y);
			return;
		}
		if (tag !== 'TR') {
			const found = clickable(el, r, s, role);
			if (found) return card(el, y, found);
		}
		if (tag === 'IMG') return;
		const level =
			/^H([1-6])$/.exec(tag)?.[1] ??
			(role === 'heading' ? el.getAttribute('aria-level') || '2' : '');
		if (level) return block(() => kids(el), '#'.repeat(Math.min(Number(level) || 2, 3)) + ' ');
		const mark =
			tag === 'NAV' || role === 'navigation'
				? 'nav'
				: tag === 'FOOTER' || tag === 'HEADER' || role === 'contentinfo' || role === 'banner'
					? 'chrome'
					: // A dialog in the page's flow (a filters sidebar) is just part of the page
						(tag === 'DIALOG' || /^(dialog|alertdialog)$/.test(role)) &&
						  (el === modal || pinned > 0 || /^(fixed|absolute)$/.test(s.position))
						? 'dialog'
						: '';
		if (mark === 'dialog') {
			flush();
			const before = lines.length;
			inDialog++;
			block(() => kids(el));
			inDialog--;
			return wrapDialog(before, el);
		}
		if (mark) {
			chrome++;
			block(() => kids(el), mark === 'nav' ? 'nav: ' : '');
			chrome--;
			return;
		}
		const item = tag === 'LI' || role === 'listitem';
		if (item && chrome) {
			// Menus: items on one line
			push(line && !/·\s*$/.test(line) ? '·' : '', y);
			return kids(el);
		}
		if (item || role === 'row') return block(() => kids(el), item ? '- ' : '| ');
		if (tag === 'TR') {
			const row = clickable(el, r, s, role);
			return block(() => {
				for (const cell of Array.from(el.children)) {
					kids(cell);
					push('|', y);
				}
				if (row) push(linkLabel('row', '', ref(el), states(el)), y);
			}, '| ');
		}
		if (tag === 'FIELDSET') {
			const legend = el.querySelector('legend');
			return block(() => {
				if (legend) push(`${clean(legend.innerText)}:`, y);
				flush();
				for (const child of children(el)) if (child !== legend) walk(child);
			});
		}
		// Inline boxes and items of a one-line flex row share the line; boxes of their own (flex
		// items, inline-blocks) are not glued to their neighbours
		const ps = el.parentElement && style(el.parentElement);
		const flexRow =
			!!ps &&
			/flex/.test(ps.display) &&
			/^row/.test(ps.flexDirection) &&
			ps.flexWrap === 'nowrap' &&
			r.height < 60;
		if (s.display === 'contents' || /^inline/.test(s.display) || flexRow) {
			const apart = flexRow || !/^(inline|contents)$/.test(s.display);
			if (apart) glue = false;
			kids(el);
			if (apart) glue = false;
		} else block(() => kids(el));
	}

	// ── The modal, then the page ──
	/**
	 * A modal hides the rest of the page: it comes first. Modal means aria-modal, an open modal
	 * <dialog>, or a fixed overlay over the middle of the screen (a cookie wall without ARIA);
	 * not an app whose whole page sits in a fixed shell, and not any role=dialog (a filters
	 * sidebar is one).
	 */
	function findModal(): Element | null {
		const candidates: Element[] = [];
		for (const d of document.querySelectorAll('dialog[open], [aria-modal=true]')) {
			let modal = d.getAttribute('aria-modal') === 'true';
			try {
				modal ||= d.matches(':modal');
			} catch {
				// older engines
			}
			if (modal) candidates.push(d);
		}
		let overlay: Element | null = null;
		const middle = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
		for (
			let a = middle;
			a && a !== document.body && a !== document.documentElement;
			a = a.parentElement
		)
			if (style(a).position === 'fixed') overlay = a;
		const app =
			!!overlay &&
			((scroller && overlay.contains(scroller)) || !!overlay.querySelector('main, [role=main]'));
		if (overlay && !app) candidates.push(overlay);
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
	out.loads = !!document.querySelector('[role=feed]');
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
export const extractInPage = ((arg: ExtractArg) => extract(arg)) as (arg: unknown) => ViewState;
const extractSource = `(arg) => {\n${PAGE_HELPERS.map(String).join('\n')}\nreturn (${String(extract)})(arg);\n}`;
extractInPage.toString = () => extractSource;
