/**
 * Agent-facing operations: page views (`snapshot`, `read`), screenshots and actions (`act`),
 * each action passed through the guard first. Actions the guard wants confirmed are parked here
 * under a random `pendingId` with the exact action and a fingerprint of the page; `confirm` runs
 * only that action, and only if the page still matches.
 *
 * Every agent request first closes tabs left idle too long (and the least recently used ones
 * over the tab limit); the result names them.
 *
 * The owner's agent view (`debug*`) reads and acts through the same code with a reading position
 * of its own: its reads never move the agent's, touch tabs or close any; its actions go through
 * the same ref resolution and guard (a `confirm` is parked here like the agent's) and count as
 * the owner using the tab. The last view returned to the agent is kept per tab, in memory only.
 */
import { randomUUID } from 'node:crypto';
import type { ElementHandle, Locator, Page } from 'patchright';
import type {
	Action,
	ActionReview,
	LocatorChain,
	ActResult,
	DebugInspect,
	ElementInspect,
	DebugLast,
	PageView,
	ReadParams,
	ScreenshotResult,
	ViewBox
} from 'protocol';
import { withTimeout, type HomeBrowser } from './browser.ts';
import { Coalescer, debugActionToAction, parseReadParams } from './debug.ts';
import { RpcFailure, toRpcError } from './errors.ts';
import { inspectElement } from './inspect.ts';
import { buildLocator } from './locators.ts';
import { redact, screenshotMask, secretValues } from './secrets.ts';
import { PageViews, refsIn, type Reader, type ViewResult } from './views.ts';
import {
	assessElementAction,
	assessNavigation,
	assessUpload,
	type ElementFacts,
	type GuardConfig,
	type Verdict
} from './guard.ts';

/** Parked actions expire: an approval given much later is about a page that has moved on */
const PENDING_TTL_MS = 15 * 60_000;
const ACTION_TIMEOUT_MS = 10_000;
const NAVIGATION_TIMEOUT_MS = 45_000;

/** Who asked for an action: the agent, or the owner through the agent view */
type Origin = 'agent' | 'owner';

type Pending = {
	tabId: string;
	action: Action;
	url: string;
	createdAt: number;
	origin: Origin;
};

/** What an action needs of its target: a script's locator, or the element behind a view ref */
type Target = {
	facts(): Promise<ElementFacts | null>;
	click(double: boolean): Promise<void>;
	/** Key by key, like a person: some sites ignore values set in one go */
	type(text: string, append: boolean): Promise<void>;
	select(values: string[]): Promise<void>;
	press(key: string): Promise<void>;
	reveal(timeout: number): Promise<void>;
	box(): Promise<{ x: number; y: number; width: number; height: number } | null>;
	release(): void;
};

function locatorTarget(locator: Locator): Target {
	const timeout = ACTION_TIMEOUT_MS;
	return {
		facts: () => locator.evaluate(collectFacts, undefined, { timeout }).catch(() => null),
		click: (double) => (double ? locator.dblclick({ timeout }) : locator.click({ timeout })),
		async type(text, append) {
			await locator.click({ timeout });
			if (!append) await locator.fill('', { timeout });
			await locator.pressSequentially(text, { delay: 20, timeout: 30_000 });
		},
		select: async (values) => void (await locator.selectOption(values, { timeout })),
		press: (key) => locator.press(key, { timeout }),
		reveal: (ms) => locator.scrollIntoViewIfNeeded({ timeout: ms }),
		box: () => locator.boundingBox(),
		release: () => {}
	};
}

/**
 * `redactor`: what the page says about a failed click goes through it (secrets typed there);
 * `cover`: the ref of what covers the element, to name in that message
 */
function elementTarget(
	element: ElementHandle,
	redactor: (text: string) => Promise<string>,
	cover?: () => Promise<string | null>
): Target {
	const timeout = ACTION_TIMEOUT_MS;
	const click = async (double: boolean) => {
		// Centre covered (a video player inside a card under the card's link): a free point of it
		await element.scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => {});
		const position = (await withTimeout(element.evaluate(freePoint), 2000, null)) ?? undefined;
		const options = { timeout, position };
		await explainTimeout(
			element,
			() => (double ? element.dblclick(options) : element.click(options)),
			redactor,
			cover
		);
	};
	return {
		facts: () =>
			withTimeout(element.evaluate(collectFacts as (el: Node) => ElementFacts), timeout, null),
		click,
		async type(text, append) {
			await click(false);
			if (!append) await element.fill('', { timeout });
			await element.type(text, { delay: 20, timeout: 30_000 });
		},
		select: async (values) => void (await element.selectOption(values, { timeout })),
		press: (key) => element.press(key, { timeout }),
		reveal: (ms) => element.scrollIntoViewIfNeeded({ timeout: ms }),
		box: () => element.boundingBox(),
		release: () => void element.dispose().catch(() => {})
	};
}

/**
 * A click that timed out says why, when it can: what covers the element's centre (an open
 * suggestions list, a banner), or that it is not visible. Otherwise the error as it was.
 */
async function explainTimeout(
	element: ElementHandle,
	run: () => Promise<void>,
	redactor: (text: string) => Promise<string>,
	cover?: () => Promise<string | null>
): Promise<void> {
	try {
		await run();
	} catch (cause) {
		if (toRpcError(cause).code !== 'TIMEOUT') throw cause;
		const why = await withTimeout(element.evaluate(obstruction), 3000, null);
		if (!why) throw cause;
		const ref = why.startsWith('covered by') && cover ? await cover().catch(() => null) : null;
		const hint = why.endsWith(ESCAPE_HINT) ? ESCAPE_HINT : '';
		const what = await redactor(why.slice(0, why.length - hint.length));
		throw new RpcFailure(
			'TIMEOUT',
			`The click did not happen: the element is ${what}${ref ? `, ${ref} in the view` : ''}${hint}. Close or use that first, then take a new view.`
		);
	}
}

/**
 * Runs in the page: when something else is on top of the element's centre, a point of the
 * element (relative to its box) where it is itself on top; null when the centre is free, off
 * screen, or no point is.
 */
export function freePoint(el: Element): { x: number; y: number } | null {
	const r = el.getBoundingClientRect();
	const root = el.getRootNode() as Document | ShadowRoot;
	const mine = (x: number, y: number) => {
		const hit = root.elementFromPoint(x, y);
		return !!hit && (hit === el || el.contains(hit));
	};
	const cx = r.left + r.width / 2;
	const cy = r.top + r.height / 2;
	if (r.width < 1 || r.height < 1 || cx < 0 || cy < 0 || cx >= innerWidth || cy >= innerHeight)
		return null;
	if (mine(cx, cy)) return null;
	const steps = [0.1, 0.3, 0.5, 0.7, 0.9];
	for (const fy of steps) {
		for (const fx of steps) {
			const x = r.left + r.width * fx;
			const y = r.top + r.height * fy;
			if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
			if (mine(x, y)) return { x: x - r.left, y: y - r.top };
		}
	}
	return null;
}

const ESCAPE_HINT = '; pressing Escape usually closes it';

/** Runs in the page: what keeps a click from reaching `el`, briefly, or null */
export function obstruction(el: Element): string | null {
	const r = el.getBoundingClientRect();
	if (r.width < 1 || r.height < 1) return 'not visible (no size)';
	const x = r.left + r.width / 2;
	const y = r.top + r.height / 2;
	if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return 'outside the visible screen';
	// Asked of el's own tree (document or shadow root): what is on top, as that tree sees it
	const hit = (el.getRootNode() as Document | ShadowRoot).elementFromPoint(x, y);
	if (!hit || hit === el || el.contains(hit)) return null;
	const words = (text: string | null | undefined, max: number) => {
		const clean = (text ?? '').replace(/\s+/g, ' ').trim();
		return clean.length > max ? clean.slice(0, max - 1) + '…' : clean;
	};
	const ROLES: Record<string, string> = {
		DIALOG: 'dialog',
		NAV: 'navigation',
		HEADER: 'header',
		FOOTER: 'footer',
		UL: 'list',
		IFRAME: 'frame',
		IMG: 'image'
	};
	// What is on top, then the widget it belongs to (an option of a suggestions list)
	const describe = (a: Element) => {
		const role = a.getAttribute('role') || ROLES[a.tagName] || a.tagName.toLowerCase();
		const label = words(
			a.getAttribute('aria-label') || a.getAttribute('title') || (a as HTMLElement).innerText,
			40
		);
		return `${role}${label ? ` "${label}"` : ''}`;
	};
	let what: Element = hit;
	for (let a: Element | null = hit, depth = 0; a && depth < 4; a = a.parentElement, depth++) {
		if (a.getAttribute('role') || ROLES[a.tagName] || a.getAttribute('aria-label')) {
			what = a;
			break;
		}
	}
	let container: Element | null = null;
	for (let a = what.parentElement; a && a !== document.body; a = a.parentElement) {
		const role = a.getAttribute('role') || ROLES[a.tagName] || '';
		if (
			/^(listbox|menu|dialog|alertdialog|tooltip|grid|tree|banner|navigation|header)$/.test(role)
		) {
			container = a;
			break;
		}
	}
	// A suggestions list or a menu left open: Escape usually closes it (ESCAPE_HINT's words: this
	// runs in the page, which cannot see that constant)
	const popup = /^(listbox|menu|option|menuitem|tooltip)$/.test(
		[container, what].map((a) => a?.getAttribute('role') || '').find(Boolean) || ''
	);
	return `covered by ${describe(what)}${container ? ` (in ${describe(container)})` : ''}${popup ? '; pressing Escape usually closes it' : ''}`;
}

/** Collects what the guard needs about an element; runs inside the page (isolated world) */
function collectFacts(el: Element): ElementFacts {
	const lower = (value: string | null | undefined) => (value ?? '').toLowerCase();
	const input = el as HTMLInputElement;
	const tag = el.tagName.toLowerCase();
	const type = lower(el.getAttribute('type'));
	const hints = (field: Element) =>
		lower(
			[
				field.getAttribute('name'),
				field.id,
				field.getAttribute('placeholder'),
				field.getAttribute('aria-label'),
				field.getAttribute('autocomplete'),
				field.getAttribute('data-testid')
			].join(' ')
		);
	const labelOf = (node: Element) =>
		(
			(node as HTMLElement).innerText ||
			(node as HTMLInputElement).value ||
			node.getAttribute('aria-label') ||
			node.getAttribute('title') ||
			node.getAttribute('alt') ||
			''
		)
			.replace(/\s+/g, ' ')
			.trim()
			.slice(0, 200);
	const form = (input.form ?? el.closest('form')) as HTMLFormElement | null;
	let formFacts: ElementFacts['form'] = null;
	if (form) {
		const fields = [...form.querySelectorAll('input, select, textarea')];
		const payment =
			/(cc-|card|carta|cvv|cvc|csc|expir|scadenza|iban|security.?code|codice.?sicurezza)/;
		const submit = form.querySelector(
			'button[type=submit], button:not([type]), input[type=submit]'
		);
		formFacts = {
			hasPassword: fields.some((field) => (field as HTMLInputElement).type === 'password'),
			paymentFields: fields.filter((field) => payment.test(hints(field))).length,
			submitLabel: submit ? labelOf(submit) : ''
		};
	}
	return {
		tag,
		type:
			tag === 'input' || tag === 'button' ? type || (tag === 'button' ? 'submit' : 'text') : type,
		role: lower(el.getAttribute('role')),
		name: labelOf(el),
		autocomplete: lower(el.getAttribute('autocomplete')),
		fieldHints: hints(el),
		isSubmit:
			(tag === 'button' && (type === '' || type === 'submit') && form !== null) ||
			(tag === 'input' && (type === 'submit' || type === 'image')),
		href: (el as HTMLAnchorElement).href ?? '',
		frameHost: location.host,
		form: formFacts
	};
}

export class Agent {
	#browser: HomeBrowser;
	#guard: GuardConfig;
	#views: PageViews;
	#pending = new Map<string, Pending>();
	/** One action at a time: interleaved clicks on one page are never what anyone wants */
	#queue: Promise<unknown> = Promise.resolve();
	/** The last view returned to the agent, per tab (gone with the tab; never persisted) */
	#lastSent = new WeakMap<Page, { page: PageView; at: number }>();
	/** Identical agent-view reads in flight share one extraction */
	#debugReads = new Coalescer<PageView>();

	constructor(browser: HomeBrowser) {
		this.#browser = browser;
		const { blockedHosts, extraConfirmWords, extraPaymentHosts } = browser.config;
		this.#guard = { blockedHosts, extraConfirmWords, extraPaymentHosts };
		this.#views = new PageViews(extraPaymentHosts);
	}

	#serial<T>(task: () => Promise<T>): Promise<T> {
		const run = this.#queue.then(task, task);
		this.#queue = run.catch(() => {});
		return run;
	}

	// ─── Reading ────────────────────────────────────────────────────────────────────────

	/** The view from the current scroll position (it becomes the reading position) */
	async snapshot(tabId?: string): Promise<PageView> {
		const closedTabs = await this.#housekeep(tabId);
		const page = this.#browser.page(tabId);
		return this.#view(page, closedTabs, () => this.#views.current(page), 'agent');
	}

	/**
	 * The next chunk of the page from the reading position (scrolling the real page there), the
	 * chunk `page`, or the lines matching `find`.
	 */
	async read(params: ReadParams): Promise<PageView> {
		const { tabId } = params;
		const find = typeof params.find === 'string' ? params.find.trim().slice(0, 200) : '';
		const number = typeof params.page === 'number' ? params.page : undefined;
		if (number !== undefined && (!Number.isInteger(number) || number < 1 || number > 1000)) {
			throw new RpcFailure('BAD_INPUT', 'page is a chunk number: 1, 2, 3…');
		}
		const closedTabs = await this.#housekeep(tabId);
		const page = this.#browser.page(tabId);
		if (find) return this.#view(page, closedTabs, () => this.#views.find(page, find), 'agent');
		// Scrolling moves the page under any action in flight: one at a time
		return this.#serial(() =>
			this.#view(page, closedTabs, () => this.#views.chunk(page, number), 'agent')
		);
	}

	/** `reader` 'agent': the view is what the agent gets, kept as the tab's last sent */
	async #view(
		page: Page,
		closedTabs: string[],
		make: () => Promise<ViewResult>,
		reader: Reader
	): Promise<PageView> {
		await page.waitForLoadState('domcontentloaded', { timeout: 10_000 }).catch(() => {});
		const view = await make();
		const state = await this.#browser.state();
		const result: PageView = {
			tabId: this.#browser.idOf(page)!,
			url: page.url(),
			title: await withTimeout(page.title(), 3000, ''),
			...view,
			closedTabs,
			tabs: state.tabs
		};
		if (reader === 'agent') this.#lastSent.set(page, { page: result, at: Date.now() });
		return result;
	}

	/**
	 * The agent is using `tabId` (default: the active tab): it is touched, then tabs idle too long
	 * are closed, except those with a pending approval.
	 */
	async #housekeep(tabId?: string): Promise<string[]> {
		this.#browser.touch(tabId);
		const keep = [...this.#pending.values()].map((pending) => pending.tabId);
		if (tabId) keep.push(tabId);
		return this.#browser.closeIdle(keep);
	}

	/**
	 * `marks`: the viewport with each ref of the last view sent to the agent boxed and labelled,
	 * to match the view with the screen (a fresh view's refs when none was sent for this page).
	 * Payment frames and secret fields stay masked either way.
	 */
	async screenshot(tabId?: string, fullPage = false, marks = false): Promise<ScreenshotResult> {
		const page = this.#browser.page(tabId);
		const shoot = (full: boolean) =>
			page.screenshot({
				type: 'jpeg',
				quality: 70,
				fullPage: full,
				timeout: 15_000,
				mask: screenshotMask(page, this.#guard.extraPaymentHosts)
			});
		const viewport = await this.#browser.viewport();
		if (!marks) {
			const data = await shoot(fullPage);
			return { mime: 'image/jpeg', data: data.toString('base64'), ...viewport };
		}
		const sent = this.#lastSent.get(page);
		const refs = sent && sent.page.url === page.url() ? refsIn(sent.page.view) : null;
		const shot = await this.#views.markedScreenshot(page, refs, () => shoot(false));
		return {
			mime: 'image/jpeg',
			data: shot.data.toString('base64'),
			...viewport,
			marks: shot.marks
		};
	}

	// ─── Acting ─────────────────────────────────────────────────────────────────────────

	/** `view: false` (scripts): the result carries no page view and no tab is closed */
	act(action: Action, tabId?: string, options: { view?: boolean } = {}): Promise<ActResult> {
		return this.#serial(() => this.#act(action, tabId, false, options.view ?? true, 'agent'));
	}

	// ─── The owner's agent view ─────────────────────────────────────────────────────────

	/**
	 * What the agent would see now, or the next chunk / a search, from the agent view's own
	 * reading position. No tab is touched or closed; the agent's position and refs stay.
	 */
	debugView(raw: Record<string, unknown>): Promise<PageView> {
		const params = parseReadParams(raw);
		const page = this.#browser.page(params.tabId);
		const key = JSON.stringify([this.#browser.idOf(page), params.page ?? null, params.find ?? '']);
		return this.#debugReads.run(key, () => {
			if (params.find) {
				const find = params.find;
				return this.#view(page, [], () => this.#views.find(page, find), 'debug');
			}
			if (params.page === undefined) {
				return this.#view(page, [], () => this.#views.current(page, 'debug'), 'debug');
			}
			// Scrolls the real page: never under an action in flight
			const number = params.page;
			return this.#serial(() =>
				this.#view(page, [], () => this.#views.chunk(page, number, 'debug'), 'debug')
			);
		});
	}

	/** The last view the agent was given for the tab */
	debugLast(tabId?: string): DebugLast {
		const sent = this.#lastSent.get(this.#browser.page(tabId));
		return sent ? { page: sent.page, at: sent.at } : { page: null, at: null };
	}

	/** The owner's action through the agent view: the agent's path, guard included */
	debugAct(raw: unknown, tabId?: string): Promise<ActResult> {
		const action = debugActionToAction(raw);
		return this.#serial(() => this.#act(action, tabId, false, true, 'owner'));
	}

	async debugBox(
		tabId: string | undefined,
		ref: unknown,
		reveal: boolean
	): Promise<ViewBox | null> {
		if (typeof ref !== 'string') throw new RpcFailure('BAD_INPUT', 'A ref is required.');
		const page = this.#browser.page(tabId);
		// Scrolling into view moves the page: not under an action in flight
		if (reveal) return this.#serial(() => this.#views.box(page, ref, true));
		return this.#views.box(page, ref, false);
	}

	debugInspect(tabId: string | undefined, x: unknown, y: unknown): Promise<DebugInspect> {
		const unit = (value: unknown) =>
			typeof value === 'number' && value >= 0 && value <= 1 ? value : null;
		const px = unit(x);
		const py = unit(y);
		if (px === null || py === null) {
			throw new RpcFailure('BAD_INPUT', 'x and y are fractions of the frame (0..1).');
		}
		return this.#views.inspect(this.#browser.page(tabId), px, py);
	}

	/**
	 * One element of the latest views by ref, for writing plugins: attributes and Playwright
	 * locators checked on the page. Read-only: no guard, no tab touched; STALE_REF as for actions.
	 */
	async inspect(tabId: string | undefined, ref: unknown): Promise<ElementInspect> {
		if (typeof ref !== 'string') throw new RpcFailure('BAD_INPUT', 'A ref is required.');
		const page = this.#browser.page(tabId);
		const element = await this.#views.resolve(page, ref);
		try {
			return await inspectElement(page, element, ref, this.#guard.extraPaymentHosts);
		} finally {
			void element.dispose().catch(() => {});
		}
	}

	/** Runs `task` in the action queue: scripts' own steps never interleave with agent actions */
	serial<T>(task: () => Promise<T>): Promise<T> {
		return this.#serial(task);
	}

	/**
	 * Sets files on a script's `<input type=file>`. `paths` are files the daemon downloaded itself
	 * (`uploads.ts`), never paths from the wire. The guard allows it only on a real file input,
	 * outside payment pages; nothing is parked (uploading commits nothing by itself).
	 */
	upload(chain: LocatorChain, paths: string[], tabId: string): Promise<ActResult> {
		return this.#serial(async () => {
			const page = this.#browser.page(tabId);
			const target = await this.#findChain(page, chain);
			const facts = await target
				.evaluate(collectFacts, undefined, { timeout: ACTION_TIMEOUT_MS })
				.catch(() => null);
			const verdict = assessUpload(
				facts,
				{ url: page.url(), host: new URL(page.url()).host },
				this.#guard
			);
			if (verdict.verdict === 'block') return { status: 'blocked', reason: verdict.reason };
			await target.setInputFiles(paths, { timeout: 60_000 });
			await settle(page, { quick: true });
			return { status: 'done', page: null };
		});
	}

	get guard(): GuardConfig {
		return this.#guard;
	}

	confirm(pendingId: string): Promise<ActResult> {
		return this.#serial(async () => {
			const pending = this.#takePending(pendingId);
			const page = this.#browser.page(pending.tabId);
			if (page.url() !== pending.url) {
				throw new RpcFailure(
					'STALE_REF',
					'The page changed since the approval was asked. Take a new view (browser_snapshot) and try again.'
				);
			}
			return this.#act(pending.action, pending.tabId, true, true, pending.origin);
		});
	}

	discard(pendingId: string): boolean {
		return this.#pending.delete(pendingId);
	}

	#takePending(pendingId: string): Pending {
		const pending = this.#pending.get(pendingId);
		this.#pending.delete(pendingId);
		if (!pending || Date.now() - pending.createdAt > PENDING_TTL_MS) {
			throw new RpcFailure('UNKNOWN_PENDING', 'This approval expired. Ask again.');
		}
		return pending;
	}

	async #act(
		action: Action,
		tabId: string | undefined,
		approved: boolean,
		withView: boolean,
		origin: Origin
	): Promise<ActResult> {
		for (const [id, pending] of this.#pending) {
			if (Date.now() - pending.createdAt > PENDING_TTL_MS) this.#pending.delete(id);
		}
		const agent = origin === 'agent';
		const reader: Reader = agent ? 'agent' : 'debug';
		// Scripts' steps (no view) leave other tabs alone; the agent's requests tidy up first.
		// The owner (agent view) uses the tab like in the live view: touched, nothing closed
		if (!agent) this.#browser.touch(tabId);
		const closedTabs = withView && agent ? await this.#housekeep(tabId) : [];
		const done = async (page: Page, note?: string): Promise<ActResult> => {
			if (!withView) return { status: 'done', page: null, ...(note ? { note } : {}) };
			// A new tab may have pushed the count over the limit
			const closed = agent
				? [...closedTabs, ...(await this.#housekeep(this.#browser.idOf(page)))]
				: [];
			const view = await this.#view(page, closed, () => this.#views.current(page, reader), reader);
			return { status: 'done', page: view, ...(note ? { note } : {}) };
		};

		// Tab management and navigation do not need a target element
		if (action.kind === 'tab') return this.#tabAction(action, done);
		const page = this.#browser.page(tabId);
		const resolvedTab = this.#browser.idOf(page)!;

		if (action.kind === 'navigate') {
			const url = normalizeUrl(action.url);
			const verdict = assessNavigation(url, this.#guard);
			if (verdict.verdict === 'block') throw new RpcFailure('BLOCKED_HOST', verdict.reason);
			await page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAVIGATION_TIMEOUT_MS });
			await settle(page, { loaded: true });
			return done(page);
		}
		if (action.kind === 'history') {
			const options = { waitUntil: 'domcontentloaded' as const, timeout: NAVIGATION_TIMEOUT_MS };
			if (action.direction === 'back') await page.goBack(options);
			else if (action.direction === 'forward') await page.goForward(options);
			else await page.reload(options);
			await settle(page, { loaded: true });
			return done(page);
		}
		if (action.kind === 'wait') {
			if (action.text) {
				await page
					.getByText(action.text)
					.first()
					.waitFor({ state: 'visible', timeout: Math.min((action.seconds ?? 15) * 1000, 30_000) });
			} else {
				await page.waitForTimeout(Math.min((action.seconds ?? 2) * 1000, 30_000));
			}
			return done(page);
		}
		if (action.kind === 'scroll') {
			const { width, height } = await this.#browser.viewport();
			if (action.ref) {
				const target = await this.#locate(page, action.ref);
				try {
					await target.reveal(ACTION_TIMEOUT_MS);
					// Late layout shifts (images, ads loading) can push it away again
					await page.waitForTimeout(300);
					const box = await target.box().catch(() => null);
					const inView =
						box &&
						box.y + box.height > 0 &&
						box.y < height &&
						box.x + box.width > 0 &&
						box.x < width;
					if (!inView) await target.reveal(ACTION_TIMEOUT_MS).catch(() => {});
				} finally {
					target.release();
				}
				// Bringing the element into view was the scroll, unless more was asked
				if (action.pages === undefined) {
					await settle(page, { maxMs: 1500 });
					return done(page);
				}
			}
			const pages = action.pages ?? 1;
			const dx = action.direction === 'left' ? -width : action.direction === 'right' ? width : 0;
			const dy = action.direction === 'up' ? -height : action.direction === 'down' ? height : 0;
			await page.mouse.move(width / 2, height / 2);
			await page.mouse.wheel(dx * 0.8 * pages, dy * 0.8 * pages);
			await settle(page, { maxMs: 1500 }); // lazy and infinite lists load
			return done(page);
		}

		// Element actions: guard first, unless the human already approved this exact action
		const urlBefore = page.url();
		const target =
			action.kind === 'press'
				? action.locator
					? await this.#locateChain(page, action.locator)
					: null
				: action.locator
					? await this.#locateChain(page, action.locator)
					: await this.#locate(page, action.ref);
		try {
			const facts = target
				? await target.facts()
				: await page
						.evaluate(() => {
							// The focused element, for Enter
							const active = document.activeElement;
							return active && active !== document.body ? true : null;
						})
						.then(async (hasFocus) =>
							hasFocus
								? page
										.locator('*:focus')
										.first()
										.evaluate(collectFacts)
										.catch(() => null)
								: null
						);
			if (!approved) {
				const pageUrl = new URL(page.url());
				const verdict: Verdict = assessElementAction(
					action,
					facts,
					{ url: page.url(), host: pageUrl.host },
					this.#guard
				);
				if (verdict.verdict === 'block') return { status: 'blocked', reason: verdict.reason };
				if (verdict.verdict === 'confirm') {
					const pendingId = randomUUID();
					this.#pending.set(pendingId, {
						tabId: resolvedTab,
						action,
						url: page.url(),
						createdAt: Date.now(),
						origin
					});
					return {
						status: 'needs_approval',
						pendingId,
						review: await this.#review(page, action, facts, target, verdict.reasons)
					};
				}
			}

			switch (action.kind) {
				case 'click':
					await target!.click(action.double === true);
					break;
				case 'type':
					await target!.type(action.text, action.append === true);
					if (action.submit) await page.keyboard.press('Enter');
					break;
				case 'select':
					await target!.select(action.values);
					break;
				case 'press':
					if (target) await target.press(action.key);
					else await page.keyboard.press(action.key);
					break;
			}
		} finally {
			target?.release();
		}
		await settle(page, withView ? { from: urlBefore } : { quick: true });
		// Scripts stay on their own tab: what opened elsewhere is not theirs to report
		if (!withView) return done(page);
		// A click can open a new tab: report the active one
		const active = this.#browser.activePage() ?? page;
		return done(
			active,
			active !== page ? 'The action opened a new tab; it is now active.' : undefined
		);
	}

	async #tabAction(
		action: Extract<Action, { kind: 'tab' }>,
		done: (page: Page) => Promise<ActResult>
	): Promise<ActResult> {
		if (action.action === 'new') {
			if (action.url) {
				const verdict = assessNavigation(normalizeUrl(action.url), this.#guard);
				if (verdict.verdict === 'block') throw new RpcFailure('BLOCKED_HOST', verdict.reason);
			}
			const page = await this.#browser.newTab(action.url ? normalizeUrl(action.url) : undefined);
			if (action.url) await settle(page, { loaded: true });
			return done(page);
		}
		if (!action.tabId && action.action === 'select') {
			throw new RpcFailure('BAD_INPUT', 'Say which tab to select.');
		}
		if (action.action === 'select') return done(await this.#browser.selectTab(action.tabId!));
		await this.#browser.closeTab(action.tabId);
		const page = this.#browser.activePage();
		return page ? done(page) : { status: 'done', page: null };
	}

	async #locateChain(page: Page, chain: LocatorChain): Promise<Target> {
		return locatorTarget(await this.#findChain(page, chain));
	}

	/** A script's locator: like a ref, it must match something now */
	async #findChain(page: Page, chain: LocatorChain): Promise<Locator> {
		const locator = buildLocator(page, chain);
		await locator
			.first()
			.waitFor({ state: 'attached', timeout: ACTION_TIMEOUT_MS })
			.catch(() => {
				throw new RpcFailure('STALE_REF', 'No element matches this locator on the page.');
			});
		// Strict, like Playwright: the guard must judge the one element that will be acted on
		const count = await locator.count();
		if (count !== 1) {
			throw new RpcFailure(
				'BAD_INPUT',
				`strict mode violation: the locator matches ${count} elements. Use .first(), .nth(i) or a more specific locator.`
			);
		}
		return locator;
	}

	/** A ref from the tab's page view: the very element it was given to, or STALE_REF */
	async #locate(page: Page, ref: string): Promise<Target> {
		const hosts = this.#guard.extraPaymentHosts;
		return elementTarget(
			await this.#views.resolve(page, ref),
			async (text) => redact(text, await secretValues(page, hosts)),
			() => this.#views.covering(page, ref)
		);
	}

	async #review(
		page: Page,
		action: Action,
		facts: ElementFacts | null,
		target: Target | null,
		reasons: string[]
	): Promise<ActionReview> {
		const url = new URL(page.url());
		const name = facts?.name ?? '';
		const verb =
			action.kind === 'click'
				? `Click "${name || facts?.tag || 'element'}"`
				: action.kind === 'type'
					? `Type into "${name || facts?.fieldHints || 'field'}" and submit`
					: action.kind === 'press'
						? `Press ${action.key}${name ? ` in "${name}"` : ''}`
						: action.kind === 'select'
							? `Choose "${action.values.join(', ')}"`
							: action.kind;
		if (target) await target.reveal(3000).catch(() => {});
		// The review goes to the owner, but also through the relay: payment fields stay masked
		const shot = await page
			.screenshot({
				type: 'jpeg',
				quality: 60,
				timeout: 10_000,
				mask: screenshotMask(page, this.#guard.extraPaymentHosts)
			})
			.catch(() => null);
		const box = target ? await target.box().catch(() => null) : null;
		const viewport = await this.#browser.viewport();
		return {
			summary: `${verb} on ${url.host}`,
			reasons,
			url: page.url(),
			host: url.host,
			element: facts ? { role: facts.role || facts.tag, name, tag: facts.tag } : null,
			screenshot: shot ? shot.toString('base64') : null,
			box: box ? { ...box, viewportWidth: viewport.width, viewportHeight: viewport.height } : null
		};
	}
}

/** `example.com` → `https://example.com` */
export function normalizeUrl(url: string): string {
	const trimmed = url.trim();
	if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return trimmed;
	return `https://${trimmed}`;
}

/** Quiet means no element added, removed or retexted for this long */
const QUIET_MS = 500;
const QUIET_AFTER_URL_CHANGE_MS = 1000;
/** Longest settle (pages with tickers and carousels are never quiet); after a navigation */
const SETTLE_MAX_MS = 3000;
const SETTLE_NAVIGATION_MAX_MS = 4000;
/** After a navigation, the page is not called quiet before this */
const NAVIGATION_MIN_MS = 1200;
/** After a navigation, how long to wait for `load` (late cookie banners come with it) */
const LOAD_WAIT_MS = 2500;

/**
 * After an action or a navigation: let a navigation start, then wait until the page is quiet
 * (no DOM mutations for QUIET_MS and no visible loading indicator, at most SETTLE_MAX_MS), so
 * the view is taken after late content: an answer box, a cookie banner, the new content of a
 * single-page app whose URL changed. `loaded`: the caller already waited for DOMContentLoaded.
 * `from`: the URL before an action, to tell whether it navigated. `maxMs`: a shorter cap.
 * `quick`: a script's step, which waits for what it needs itself: only a navigation's start.
 */
export async function settle(
	page: Page,
	options: { loaded?: boolean; from?: string; maxMs?: number; quick?: boolean } = {}
): Promise<void> {
	const started = Date.now();
	if (options.quick) {
		await page.waitForTimeout(300);
		await page.waitForLoadState('domcontentloaded', { timeout: 8000 }).catch(() => {});
		await page.waitForTimeout(300);
		return;
	}
	if (!options.loaded) {
		await page.waitForTimeout(150);
		await page.waitForLoadState('domcontentloaded', { timeout: 8000 }).catch(() => {});
	}
	const moved = options.from !== undefined && page.url() !== options.from;
	if (options.loaded || moved) {
		await page
			.waitForLoadState('load', { timeout: Math.min(LOAD_WAIT_MS, options.maxMs ?? LOAD_WAIT_MS) })
			.catch(() => {});
	}
	// A single-page app that changed its URL fetches the new content first: a longer quiet
	const quietMs = moved ? QUIET_AFTER_URL_CHANGE_MS : QUIET_MS;
	const cap = options.maxMs ?? (options.loaded ? SETTLE_NAVIGATION_MAX_MS : SETTLE_MAX_MS);
	const deadline = Math.max(started + cap, Date.now() + 500);
	// After a navigation, quiet only counts after a moment: consent banners come from scripts
	// that load after the page (the DOM is still while they download)
	const minMs = options.loaded ? NAVIGATION_MIN_MS : 0;
	// A navigation in the middle destroys the context: wait for the new document and go on
	for (let attempt = 0; attempt < 3 && Date.now() < deadline - 100; attempt++) {
		const left = deadline - Date.now();
		const quiet = await page
			.evaluate(waitQuiet, { quietMs, maxMs: left, minMs })
			.then(() => true)
			.catch(() => false);
		if (quiet) return;
		await page
			.waitForLoadState('domcontentloaded', { timeout: Math.max(1, deadline - Date.now()) })
			.catch(() => {});
	}
}

/** Runs in the page (isolated world): resolves once the DOM is quiet, or after `maxMs` */
export function waitQuiet(options: {
	quietMs: number;
	maxMs: number;
	minMs?: number;
}): Promise<number> {
	return new Promise((resolve) => {
		const start = performance.now();
		let last = start;
		const observer = new MutationObserver(() => {
			last = performance.now();
		});
		observer.observe(document, { subtree: true, childList: true, characterData: true });
		const LOADING = /(^|[\s_-])(spinner|loader|loading|skeleton|shimmer)([\s_-]|$)/i;
		const busy = () => {
			for (const el of document.querySelectorAll(
				'[aria-busy=true], [role=progressbar], [class*=spin], [class*=load], [class*=skeleton], [class*=shimmer]'
			)) {
				const named =
					el.getAttribute('aria-busy') === 'true' ||
					el.getAttribute('role') === 'progressbar' ||
					LOADING.test(el.getAttribute('class') || '');
				if (!named) continue;
				const r = el.getBoundingClientRect();
				if (r.width < 4 || r.height < 4 || r.bottom < 0 || r.top > innerHeight) continue;
				if (getComputedStyle(el).visibility === 'hidden') continue;
				if (el.checkVisibility && !el.checkVisibility({ opacityProperty: true })) continue;
				return true;
			}
			return false;
		};
		const tick = () => {
			const now = performance.now();
			const quiet = now - start >= (options.minMs ?? 0) && now - last >= options.quietMs && !busy();
			if (now - start >= options.maxMs || quiet) {
				observer.disconnect();
				resolve(Math.round(now - start));
			} else setTimeout(tick, 100);
		};
		setTimeout(tick, 100);
	});
}
