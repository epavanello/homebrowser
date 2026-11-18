/**
 * Agent-facing operations: snapshot, read, screenshot and actions (`act`), each one passed
 * through the guard first. Actions the guard wants confirmed are parked here under a random
 * `pendingId` with the exact action and a fingerprint of the page; `confirm` runs only that
 * action, and only if the page still matches.
 */
import { randomUUID } from 'node:crypto';
import type { Locator, Page } from 'patchright';
import {
	MAX_READ_CHARS,
	MAX_SNAPSHOT_CHARS,
	type Action,
	type ActionReview,
	type LocatorChain,
	type ActResult,
	type PageSnapshot,
	type ReadResult,
	type ScreenshotResult
} from 'protocol';
import { withTimeout, type HomeBrowser } from './browser.ts';
import { RpcFailure } from './errors.ts';
import { buildLocator } from './locators.ts';
import { redact, screenshotMask, secretValues } from './secrets.ts';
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

type Pending = {
	tabId: string;
	action: Action;
	url: string;
	createdAt: number;
};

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
	#pending = new Map<string, Pending>();
	/** One action at a time: interleaved clicks on one page are never what anyone wants */
	#queue: Promise<unknown> = Promise.resolve();

	constructor(browser: HomeBrowser) {
		this.#browser = browser;
		const { blockedHosts, extraConfirmWords, extraPaymentHosts } = browser.config;
		this.#guard = { blockedHosts, extraConfirmWords, extraPaymentHosts };
	}

	#serial<T>(task: () => Promise<T>): Promise<T> {
		const run = this.#queue.then(task, task);
		this.#queue = run.catch(() => {});
		return run;
	}

	// ─── Reading ────────────────────────────────────────────────────────────────────────

	async snapshot(tabId?: string): Promise<PageSnapshot> {
		const page = this.#browser.page(tabId);
		await page.waitForLoadState('domcontentloaded', { timeout: 10_000 }).catch(() => {});
		const secrets = await secretValues(page, this.#guard.extraPaymentHosts);
		let snapshot = redact(await page.ariaSnapshot({ mode: 'ai', timeout: 15_000 }), secrets);
		const truncated = snapshot.length > MAX_SNAPSHOT_CHARS;
		if (truncated) snapshot = snapshot.slice(0, MAX_SNAPSHOT_CHARS);
		const state = await this.#browser.state();
		return {
			tabId: this.#browser.idOf(page)!,
			url: page.url(),
			title: await withTimeout(page.title(), 3000, ''),
			snapshot,
			truncated,
			tabs: state.tabs
		};
	}

	async read(tabId?: string): Promise<ReadResult> {
		const page = this.#browser.page(tabId);
		const secrets = await secretValues(page, this.#guard.extraPaymentHosts);
		let text = redact(await page.evaluate(() => document.body?.innerText ?? ''), secrets);
		text = text.replace(/\n{3,}/g, '\n\n').trim();
		const truncated = text.length > MAX_READ_CHARS;
		return {
			tabId: this.#browser.idOf(page)!,
			url: page.url(),
			title: await withTimeout(page.title(), 3000, ''),
			text: truncated ? text.slice(0, MAX_READ_CHARS) : text,
			truncated
		};
	}

	async screenshot(tabId?: string, fullPage = false): Promise<ScreenshotResult> {
		const page = this.#browser.page(tabId);
		const data = await page.screenshot({
			type: 'jpeg',
			quality: 70,
			fullPage,
			timeout: 15_000,
			mask: screenshotMask(page, this.#guard.extraPaymentHosts)
		});
		const viewport = await this.#browser.viewport();
		return { mime: 'image/jpeg', data: data.toString('base64'), ...viewport };
	}

	// ─── Acting ─────────────────────────────────────────────────────────────────────────

	/** `snapshot: false` (scripts): the result carries no page snapshot */
	act(action: Action, tabId?: string, options: { snapshot?: boolean } = {}): Promise<ActResult> {
		return this.#serial(() => this.#act(action, tabId, false, options.snapshot ?? true));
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
			const target = await this.#locateChain(page, chain);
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
			await settle(page);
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
					'The page changed since the approval was asked. Take a new snapshot and try again.'
				);
			}
			return this.#act(pending.action, pending.tabId, true, true);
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
		withSnapshot: boolean
	): Promise<ActResult> {
		const done = (page: Page, note?: string): Promise<ActResult> =>
			withSnapshot
				? this.#done(page, note)
				: Promise.resolve({ status: 'done', page: null, ...(note ? { note } : {}) });
		for (const [id, pending] of this.#pending) {
			if (Date.now() - pending.createdAt > PENDING_TTL_MS) this.#pending.delete(id);
		}

		// Tab management and navigation do not need a target element
		if (action.kind === 'tab') return this.#tabAction(action);
		const page = this.#browser.page(tabId);
		const resolvedTab = this.#browser.idOf(page)!;

		if (action.kind === 'navigate') {
			const url = normalizeUrl(action.url);
			const verdict = assessNavigation(url, this.#guard);
			if (verdict.verdict === 'block') throw new RpcFailure('BLOCKED_HOST', verdict.reason);
			await page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAVIGATION_TIMEOUT_MS });
			return done(page);
		}
		if (action.kind === 'history') {
			const options = { waitUntil: 'domcontentloaded' as const, timeout: NAVIGATION_TIMEOUT_MS };
			if (action.direction === 'back') await page.goBack(options);
			else if (action.direction === 'forward') await page.goForward(options);
			else await page.reload(options);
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
			const target = action.ref ? await this.#locate(page, action.ref) : null;
			if (target) await target.scrollIntoViewIfNeeded({ timeout: ACTION_TIMEOUT_MS });
			const { width, height } = await this.#browser.viewport();
			const pages = action.pages ?? 1;
			const dx = action.direction === 'left' ? -width : action.direction === 'right' ? width : 0;
			const dy = action.direction === 'up' ? -height : action.direction === 'down' ? height : 0;
			await page.mouse.move(width / 2, height / 2);
			await page.mouse.wheel(dx * 0.8 * pages, dy * 0.8 * pages);
			await page.waitForTimeout(400);
			return done(page);
		}

		// Element actions: guard first, unless the human already approved this exact action
		const target =
			action.kind === 'press'
				? action.locator
					? await this.#locateChain(page, action.locator)
					: null
				: action.locator
					? await this.#locateChain(page, action.locator)
					: await this.#locate(page, action.ref);
		const facts = target
			? await target
					.evaluate(collectFacts, undefined, { timeout: ACTION_TIMEOUT_MS })
					.catch(() => null)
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
					createdAt: Date.now()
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
				if (action.double) await target!.dblclick({ timeout: ACTION_TIMEOUT_MS });
				else await target!.click({ timeout: ACTION_TIMEOUT_MS });
				break;
			case 'type':
				await target!.click({ timeout: ACTION_TIMEOUT_MS });
				if (!action.append) await target!.fill('', { timeout: ACTION_TIMEOUT_MS });
				// Key by key, like a person: some sites ignore values set in one go
				await target!.pressSequentially(action.text, { delay: 20, timeout: 30_000 });
				if (action.submit) await page.keyboard.press('Enter');
				break;
			case 'select':
				await target!.selectOption(action.values, { timeout: ACTION_TIMEOUT_MS });
				break;
			case 'press':
				if (target) await target.press(action.key, { timeout: ACTION_TIMEOUT_MS });
				else await page.keyboard.press(action.key);
				break;
		}
		await settle(page);
		// Scripts stay on their own tab: what opened elsewhere is not theirs to report
		if (!withSnapshot) return done(page);
		// A click can open a new tab: report the active one
		const active = this.#browser.activePage() ?? page;
		return done(
			active,
			active !== page ? 'The action opened a new tab; it is now active.' : undefined
		);
	}

	async #tabAction(action: Extract<Action, { kind: 'tab' }>): Promise<ActResult> {
		if (action.action === 'new') {
			if (action.url) {
				const verdict = assessNavigation(normalizeUrl(action.url), this.#guard);
				if (verdict.verdict === 'block') throw new RpcFailure('BLOCKED_HOST', verdict.reason);
			}
			const page = await this.#browser.newTab(action.url ? normalizeUrl(action.url) : undefined);
			return this.#done(page);
		}
		if (!action.tabId && action.action === 'select') {
			throw new RpcFailure('BAD_INPUT', 'Say which tab to select.');
		}
		if (action.action === 'select') return this.#done(await this.#browser.selectTab(action.tabId!));
		await this.#browser.closeTab(action.tabId);
		const page = this.#browser.activePage();
		return page ? this.#done(page) : { status: 'done', page: null };
	}

	/** A script's locator: like a ref, it must match something now */
	async #locateChain(page: Page, chain: LocatorChain): Promise<Locator> {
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

	async #locate(page: Page, ref: string): Promise<Locator> {
		if (!/^(f\d+)?e\d+$/.test(ref)) {
			throw new RpcFailure(
				'BAD_INPUT',
				`"${ref}" is not an element ref (like e12) from the snapshot.`
			);
		}
		const locator = page.getByRef(ref);
		const count = await locator.count().catch(() => 0);
		if (count === 0) {
			throw new RpcFailure(
				'STALE_REF',
				`Element ${ref} is not on the page any more. Take a new snapshot.`
			);
		}
		return locator.first();
	}

	async #done(page: Page, note?: string): Promise<ActResult> {
		const snapshot = await this.snapshot(this.#browser.idOf(page));
		return { status: 'done', page: snapshot, ...(note ? { note } : {}) };
	}

	async #review(
		page: Page,
		action: Action,
		facts: ElementFacts | null,
		target: Locator | null,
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
		if (target) await target.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
		// The review goes to the owner, but also through the relay: payment fields stay masked
		const shot = await page
			.screenshot({
				type: 'jpeg',
				quality: 60,
				timeout: 10_000,
				mask: screenshotMask(page, this.#guard.extraPaymentHosts)
			})
			.catch(() => null);
		const box = target ? await target.boundingBox().catch(() => null) : null;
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

/** After an action: let a navigation start and the DOM settle, without waiting for every ad */
async function settle(page: Page): Promise<void> {
	await page.waitForTimeout(300);
	await page.waitForLoadState('domcontentloaded', { timeout: 8000 }).catch(() => {});
	await page.waitForTimeout(300);
}
