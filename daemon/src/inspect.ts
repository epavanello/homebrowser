/**
 * `inspect`: one element of the page view, for writing plugins and scripts. Read-only: its tag,
 * role, accessible name, key attributes, box, whether it is visible or covered, Playwright
 * locators checked on the live page (how many elements each matches and which one is this), and
 * a locator for the repeated item it is inside (a card in a list), to loop over in a plugin.
 *
 * Candidates are built in the page (isolated world, like the view) and checked with the
 * browser's own locators, so what is said to be unique is what a script would find. Attribute
 * values and names go through the same secret redaction as the view.
 */
import type { ElementHandle, Frame, Page } from 'patchright';
import type { ElementInspect, InspectLocator, LocatorChain } from 'protocol';
import { buildLocator } from './locators.ts';
import { redact, secretValues } from './secrets.ts';

/** At most this many locators are listed */
const MAX_LOCATORS = 6;
const CHECK_TIMEOUT_MS = 3000;

type Candidate = { chain: LocatorChain };

/** What the page says about the element (see `describe`) */
type Described = Omit<ElementInspect, 'ref' | 'frame' | 'locators' | 'item'> & {
	candidates: Candidate[];
	items: (Candidate & { tag: string })[];
};

/** The element behind `ref`, described and with its locators checked */
export async function inspectElement(
	page: Page,
	element: ElementHandle,
	ref: string,
	extraPaymentHosts: string[] = []
): Promise<ElementInspect> {
	const frame = (await element.ownerFrame()) ?? page.mainFrame();
	const facts = await element.evaluate(describe);
	const locators: InspectLocator[] = [];
	for (const candidate of facts.candidates) {
		if (locators.filter((l) => l.count === 1).length >= MAX_LOCATORS - 1) break;
		const checked = await check(frame, element, candidate.chain, false);
		if (checked && !locators.some((l) => l.code === checked.code)) locators.push(checked);
	}
	// Unique ones first, in order of preference; at most one that needs .nth()
	const unique = locators.filter((l) => l.count === 1);
	const shown = [...unique, ...locators.filter((l) => l.count > 1).slice(0, 1)];
	let item: ElementInspect['item'] = null;
	for (const candidate of facts.items) {
		const checked = await check(frame, element, candidate.chain, true);
		if (checked && checked.count >= 3) {
			item = { ...checked, tag: candidate.tag };
			break;
		}
	}
	const secrets = await secretValues(page, extraPaymentHosts);
	const clean = (text: string) => redact(text, secrets);
	let host: string | null = null;
	if (frame !== page.mainFrame()) {
		try {
			host = new URL(frame.url()).host || frame.url();
		} catch {
			host = frame.url();
		}
	}
	return {
		ref,
		tag: facts.tag,
		role: facts.role,
		name: clean(facts.name),
		attributes: Object.fromEntries(
			Object.entries(facts.attributes).map(([key, value]) => [key, clean(value)])
		),
		classes: facts.classes,
		box: facts.box,
		visible: facts.visible,
		coveredBy: facts.coveredBy && clean(facts.coveredBy),
		frame: host,
		locators: shown.slice(0, MAX_LOCATORS).map((l) => ({ ...l, code: clean(l.code) })),
		item: item && { ...item, code: clean(item.code) }
	};
}

/**
 * How many elements the chain matches on the frame and which one is the element (or, for
 * `getByText`, holds the text inside it; for an item, contains it). Null when none is.
 */
async function check(
	frame: Frame,
	element: ElementHandle,
	chain: LocatorChain,
	container: boolean
): Promise<InspectLocator | null> {
	try {
		const locator = buildLocator(frame, chain);
		const found = await Promise.race([
			locator.evaluateAll(
				(els, [target, outer]) => ({
					count: els.length,
					index: els.findIndex((e) =>
						outer ? e.contains(target as Node) : e === target || (target as Node).contains(e)
					)
				}),
				[element, container] as const
			),
			new Promise<null>((resolve) => setTimeout(() => resolve(null), CHECK_TIMEOUT_MS))
		]);
		if (!found || found.index < 0) return null;
		return { code: codeOf(chain), count: found.count, index: found.index };
	} catch {
		return null;
	}
}

/** A chain as script code: `page.getByRole('button', { name: 'Search', exact: true })` */
export function codeOf(chain: LocatorChain): string {
	const literal = (value: unknown): string =>
		typeof value === 'string'
			? `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n')}'`
			: typeof value === 'object' && value
				? `{ ${Object.entries(value)
						.map(([key, inner]) => `${key}: ${literal(inner)}`)
						.join(', ')} }`
				: String(value);
	return (
		'page' +
		chain
			.map(
				([method, ...args]) =>
					`.${method}(${args
						.filter((a) => a !== undefined)
						.map(literal)
						.join(', ')})`
			)
			.join('')
	);
}

/**
 * Runs in the element's frame (isolated world): the facts about it and locator candidates, in
 * order of preference (Playwright's own advice): test id, role and name, label, placeholder,
 * exact text, then short CSS (id, stable attributes, stable classes, a short path). Items: the
 * repeated ancestors (siblings alike), nearest first.
 */
function describe(node: Node): Described {
	const el = node as Element;
	const clean = (text: string | null | undefined) => (text || '').replace(/\s+/g, ' ').trim();
	const tag = el.tagName.toLowerCase();
	const type = (el.getAttribute('type') || '').toLowerCase();
	const field = /^(input|textarea|select)$/.test(tag);

	/** Ids and classes that look generated (hashes, counters, framework ids) */
	const hashed = (value: string) =>
		/\d{3,}|[:[\]/.!@#%]/.test(value) ||
		(value.length <= 5 && /[a-z][A-Z]/.test(value)) ||
		value
			.split(/[-_]+/)
			.some((part) => part.length >= 5 && /\d/.test(part) && /[a-z]/i.test(part)) ||
		(/^[a-z0-9]{5,}$/i.test(value) &&
			/[A-Z]/.test(value) &&
			/[a-z]/.test(value) &&
			/\d/.test(value));
	/** Classes that say how something looks or what state it is in, not what it is */
	const utility = (value: string) =>
		value.length <= 2 ||
		/^-?[a-z]+(-[a-z]+)*-(\d+|xs|sm|md|lg|xl|\d?xl|full|auto|px|none)$/.test(value) ||
		/^(is|has)-/.test(value) ||
		/^(flex|grid|block|inline|hidden|relative|absolute|fixed|sticky|static|container|row|col|clearfix|truncate|italic|bold|underline|uppercase|lowercase|visible|invisible|border|rounded|shadow|transition|active|selected|open|disabled|focus|hover|current|checked)$/.test(
			value
		);
	const stableClasses = (a: Element) => [...a.classList].filter((c) => !hashed(c) && !utility(c));
	const css = (value: string) => CSS.escape(value);
	const attrValue = (value: string) => value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

	// ── Role and name (Playwright computes the same from ARIA; checked after) ──
	const IMPLICIT: Record<string, string> = {
		button: 'button',
		select: 'combobox',
		textarea: 'textbox',
		li: 'listitem',
		ul: 'list',
		ol: 'list',
		nav: 'navigation',
		main: 'main',
		article: 'article',
		table: 'table',
		tr: 'row',
		td: 'cell',
		th: 'columnheader',
		option: 'option',
		dialog: 'dialog',
		img: 'img',
		h1: 'heading',
		h2: 'heading',
		h3: 'heading',
		h4: 'heading',
		h5: 'heading',
		h6: 'heading'
	};
	const INPUT_ROLES: Record<string, string> = {
		button: 'button',
		submit: 'button',
		reset: 'button',
		image: 'button',
		checkbox: 'checkbox',
		radio: 'radio',
		range: 'slider',
		number: 'spinbutton',
		search: 'searchbox',
		text: 'textbox',
		email: 'textbox',
		tel: 'textbox',
		url: 'textbox',
		'': 'textbox'
	};
	const role =
		(el.getAttribute('role') || '').split(/\s+/)[0] ||
		(tag === 'a' ? (el.hasAttribute('href') ? 'link' : '') : '') ||
		(tag === 'input' ? (el.hasAttribute('list') ? 'combobox' : (INPUT_ROLES[type] ?? '')) : '') ||
		(tag === 'select' && ((el as HTMLSelectElement).multiple || (el as HTMLSelectElement).size > 1)
			? 'listbox'
			: '') ||
		IMPLICIT[tag] ||
		'';
	const byIds = (attr: string) =>
		clean(
			(el.getAttribute(attr) || '')
				.split(/\s+/)
				.filter(Boolean)
				.map((id) => (document.getElementById(id) as HTMLElement | null)?.innerText || '')
				.join(' ')
		);
	const labels = clean(
		[...((el as HTMLInputElement).labels ?? [])].map((l) => (l as HTMLElement).innerText).join(' ')
	);
	const text = clean((el as HTMLElement).innerText ?? el.textContent);
	const button = tag === 'input' && /^(submit|button|reset)$/.test(type);
	const name =
		clean(el.getAttribute('aria-label')) ||
		byIds('aria-labelledby') ||
		labels ||
		(button ? clean((el as HTMLInputElement).value) : field ? '' : text) ||
		clean(el.getAttribute('alt')) ||
		clean(el.querySelector('img[alt]')?.getAttribute('alt')) ||
		clean(el.getAttribute('title')) ||
		(field ? clean(el.getAttribute('placeholder')) : '');

	// ── Attributes, classes, box, coverage ──
	const KEEP =
		/^(id|name|type|href|for|role|placeholder|title|alt|data-testid|data-test-id|data-test|data-qa|data-cy|aria-[\w-]+)$/;
	const attributes: Record<string, string> = {};
	for (const attr of el.attributes) {
		if (!KEEP.test(attr.name) || !attr.value) continue;
		attributes[attr.name] = attr.value.length > 80 ? attr.value.slice(0, 79) + '…' : attr.value;
	}
	const classes = stableClasses(el).slice(0, 6);
	const r = el.getBoundingClientRect();
	const box =
		r.width || r.height ? { x: r.left, y: r.top, width: r.width, height: r.height } : null;
	const visible =
		r.width >= 2 &&
		r.height >= 2 &&
		(!el.checkVisibility ||
			el.checkVisibility({ opacityProperty: true, visibilityProperty: true }));
	let coveredBy: string | null = null;
	const cx = r.left + r.width / 2;
	const cy = r.top + r.height / 2;
	if (visible && cx >= 0 && cy >= 0 && cx < innerWidth && cy < innerHeight) {
		const hit = (el.getRootNode() as Document | ShadowRoot).elementFromPoint(cx, cy);
		if (hit && hit !== el && !el.contains(hit) && !hit.contains(el)) {
			const label = clean(hit.getAttribute('aria-label') || (hit as HTMLElement).innerText).slice(
				0,
				40
			);
			coveredBy = `${hit.tagName.toLowerCase()}${hit.id && !hashed(hit.id) ? '#' + hit.id : ''}${label ? ` "${label}"` : ''}`;
		}
	}

	// ── Locator candidates ──
	const candidates: Candidate[] = [];
	const testId = el.getAttribute('data-testid');
	if (testId) candidates.push({ chain: [['getByTestId', testId]] });
	// A long name or label (screen-reader instructions after it): its first words, as a substring
	const words = (value: string) => {
		if (value.length <= 60) return { value, exact: true };
		const cut = value.slice(0, 40);
		const end = cut.lastIndexOf(' ') > 10 ? cut.lastIndexOf(' ') : 40;
		return { value: cut.slice(0, end).replace(/[\s,.;:]+$/, ''), exact: false };
	};
	if (role && name) {
		const { value, exact } = words(name);
		candidates.push({
			chain: [['getByRole', role, exact ? { name: value, exact } : { name: value }]]
		});
	}
	const label = clean(el.getAttribute('aria-label')) || byIds('aria-labelledby') || labels;
	const labelled =
		field || /^(textbox|searchbox|combobox|checkbox|radio|switch|slider|spinbutton)$/.test(role);
	if (labelled && label) {
		const { value, exact } = words(label);
		candidates.push({
			chain: exact ? [['getByLabel', value, { exact }]] : [['getByLabel', value]]
		});
	}
	const placeholder = clean(el.getAttribute('placeholder'));
	if (placeholder) candidates.push({ chain: [['getByPlaceholder', placeholder, { exact: true }]] });
	if (!field && text && text.length <= 60)
		candidates.push({ chain: [['getByText', text, { exact: true }]] });
	const alt = clean(el.getAttribute('alt'));
	if (alt) candidates.push({ chain: [['getByAltText', alt, { exact: true }]] });
	/** The most specific short CSS for one element: id, test attribute, name, tag.classes */
	const own = (a: Element): string[] => {
		const t = a.tagName.toLowerCase();
		const out: string[] = [];
		if (a.id && !hashed(a.id) && a.id.length <= 40) out.push(`#${css(a.id)}`);
		for (const attr of ['data-testid', 'data-test-id', 'data-test', 'data-qa', 'data-cy']) {
			const value = a.getAttribute(attr);
			if (value) out.push(`[${attr}="${attrValue(value)}"]`);
		}
		const nameAttr = a.getAttribute('name');
		if (nameAttr) out.push(`${t}[name="${attrValue(nameAttr)}"]`);
		const cls = stableClasses(a).slice(0, 2);
		if (cls.length) out.push(t + cls.map((c) => '.' + css(c)).join(''));
		return out;
	};
	const selectors = own(el);
	const aria = el.getAttribute('aria-label');
	if (aria && aria.length <= 60) selectors.push(`${tag}[aria-label="${attrValue(aria)}"]`);
	const href = el.getAttribute('href');
	if (tag === 'a' && href && href.length <= 80 && !/^javascript:/i.test(href))
		selectors.push(`a[href="${attrValue(href)}"]`);
	// A short path from the nearest ancestor that has something to name it by
	const step = (a: Element) => {
		const t = a.tagName.toLowerCase();
		const cls = stableClasses(a)[0];
		const parent = a.parentElement;
		const same = parent ? [...parent.children].filter((c) => c.tagName === a.tagName) : [a];
		const nth = same.length > 1 ? `:nth-of-type(${same.indexOf(a) + 1})` : '';
		return t + (cls ? '.' + css(cls) : '') + nth;
	};
	const path = [step(el)];
	for (
		let a = el.parentElement, depth = 0;
		a && a !== document.body && depth < 4;
		a = a.parentElement, depth++
	) {
		const anchor = own(a)[0];
		path.unshift(anchor ?? step(a));
		if (anchor) break;
	}
	selectors.push(path.join(' > '));
	for (const selector of selectors) candidates.push({ chain: [['locator', selector]] });

	// ── The repeated item it is in: an ancestor (or itself) among siblings alike ──
	const items: Described['items'] = [];
	for (
		let a: Element | null = el, depth = 0;
		a && a !== document.body && depth < 10;
		a = a.parentElement, depth++
	) {
		const parent = a.parentElement;
		if (!parent) break;
		const t = a.tagName.toLowerCase();
		const cls = stableClasses(a)[0];
		const testAttr = a.getAttribute('data-testid');
		const alike = [...parent.children].filter(
			(c) =>
				c.tagName === a!.tagName &&
				(testAttr ? c.getAttribute('data-testid') === testAttr : !cls || c.classList.contains(cls))
		);
		// Words, pictures and fields are not items; a link is one when it is named like a card
		if (/^(p|br|img|svg|input|option|label|td|th)$/.test(t)) continue;
		if (/^(a|span|b|i|em|strong|small|button)$/.test(t) && !cls && !testAttr) continue;
		if (alike.length < 3) continue;
		if (testAttr) items.push({ chain: [['getByTestId', testAttr]], tag: t });
		if (cls) items.push({ chain: [['locator', `${t}.${css(cls)}`]], tag: t });
		const holder = own(parent)[0];
		if (holder) items.push({ chain: [['locator', `${holder} > ${t}`]], tag: t });
		if (/^(li|article|tr)$/.test(t)) items.push({ chain: [['locator', t]], tag: t });
		if (items.length) break;
	}
	return { tag, role, name, attributes, classes, box, visible, coveredBy, candidates, items };
}
