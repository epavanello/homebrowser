/**
 * Scripts (plugins) as the daemon sees them: one Playwright call at a time (`script.op`), never
 * code. The script itself runs in a sandbox next to the relay; whatever it asks arrives here as
 * data and goes through the same checks as the agent's tools:
 * - actions (click, fill, press, select, goto) go through `Agent.act`, so the guard decides and
 *   sensitive ones are parked for the owner exactly like the agent's;
 * - reads are redacted like page views (secrets the owner typed never leave);
 * - a run has its own tab and a list of hosts: it navigates and records responses only there;
 * - recorded responses expose url, status and the JSON body (redacted). No headers, no cookies,
 *   no requests of its own, nothing from authentication endpoints.
 */
import type { Page, Response } from 'patchright';
import {
	LOCATOR_READS,
	MAX_SCRIPT_HOSTS,
	MAX_SCRIPT_VALUE_CHARS,
	type ActResult,
	type LocatorChain,
	type RecordedResponse,
	type ScriptOp,
	type ScriptOpResult
} from 'protocol';
import { normalizeUrl, type Agent } from './agent.ts';
import type { HomeBrowser } from './browser.ts';
import { RpcFailure } from './errors.ts';
import { hostMatches } from './guard.ts';
import { buildLocator, validateChain } from './locators.ts';
import { redact, secretValues } from './secrets.ts';
import { checkUploadList, Uploads } from './uploads.ts';

/** A run left alone this long (an approval never answered, a relay restart) closes its tab */
const RUN_IDLE_MS = 30 * 60_000;
const MAX_RECORDED = 500;
const MAX_LISTED = 100;
const MAX_BODY_BYTES = 2_000_000;
const MAX_WAIT_MS = 45_000;
const READ_TIMEOUT_MS = 10_000;
/** A setInputFiles call waits this long for its downloads, then answers `pending` (RPCs are short) */
const UPLOAD_WAIT_MS = 40_000;

/** Paths of sign-in, token and session endpoints: never recorded, whatever the host */
export const AUTH_PATH =
	/(^|[/._-])(oauth2?|login|logout|sign[-_]?in|sign[-_]?up|sessions?|tokens?|auth|authorize|password|passwd|2fa|mfa|otp|credentials?)([/._-]|$)/i;

/** Query parameters whose values look like credentials are blanked in recorded URLs */
const SECRET_PARAM =
	/^(access_?token|refresh_?token|id_?token|token|api_?key|key|secret|client_secret|auth|authorization|session|session_?id|sid|password|passwd|sig|signature|code|state|otp)$/i;

type Recorded = RecordedResponse & { response: Response };

type Run = {
	id: string;
	hosts: string[];
	tabId: string | null;
	/** The tab that was active before the run opened its own: selected again at the end */
	returnTo: string | null;
	recorded: Recorded[];
	nextId: number;
	waiters: Set<() => void>;
	lastUsed: number;
};

const bad = (message: string) => new RpcFailure('BAD_INPUT', message);
const clamp = (value: unknown, min: number, max: number, fallback: number) =>
	typeof value === 'number' && Number.isFinite(value)
		? Math.min(max, Math.max(min, value))
		: fallback;

/** `x.com`, `*.x.com` → `x.com` (a host covers its subdomains, like the guard's lists) */
export function normalizeHosts(value: unknown): string[] {
	if (!Array.isArray(value) || value.length === 0 || value.length > MAX_SCRIPT_HOSTS) {
		throw bad(`A script declares 1 to ${MAX_SCRIPT_HOSTS} hosts.`);
	}
	return value.map((entry) => {
		const host = String(entry).trim().toLowerCase().replace(/^\*\./, '');
		const name = /^(?=.{3,253}$)([a-z0-9-]+\.)+[a-z0-9-]{2,}$/.test(host);
		const ipv4 = /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
		if (!name && !ipv4 && host !== 'localhost') {
			throw bad(`"${String(entry)}" is not a host name.`);
		}
		return host;
	});
}

export function scrubUrl(raw: string): string {
	try {
		const url = new URL(raw);
		for (const name of [...url.searchParams.keys()]) {
			if (SECRET_PARAM.test(name)) url.searchParams.set(name, '[redacted]');
		}
		return url.toString();
	} catch {
		return raw;
	}
}

/** Whether a response of a run's tab may be recorded */
export function recordable(url: string, resourceType: string, hosts: string[]): boolean {
	if (resourceType !== 'fetch' && resourceType !== 'xhr') return false;
	try {
		const parsed = new URL(url);
		if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
		return hostMatches(parsed.hostname, hosts) && !AUTH_PATH.test(parsed.pathname);
	} catch {
		return false;
	}
}

function sized(value: unknown): unknown {
	const json = JSON.stringify(value ?? null);
	if (json.length > MAX_SCRIPT_VALUE_CHARS) {
		throw bad(
			`The value is too large (${json.length} characters, max ${MAX_SCRIPT_VALUE_CHARS}). Read less at a time.`
		);
	}
	return value ?? null;
}

function fromAct(result: ActResult, page: Page): ScriptOpResult {
	if (result.status === 'done') return { status: 'done', value: null, url: page.url() };
	return result;
}

export class Scripts {
	#browser: HomeBrowser;
	#agent: Agent;
	#runs = new Map<string, Run>();
	#uploads: Uploads;

	constructor(browser: HomeBrowser, agent: Agent, uploads = new Uploads()) {
		this.#browser = browser;
		this.#agent = agent;
		this.#uploads = uploads;
		setInterval(() => {
			for (const run of this.#runs.values()) {
				if (Date.now() - run.lastUsed > RUN_IDLE_MS) void this.end(run.id);
			}
		}, 60_000).unref();
	}

	async op(runId: unknown, hosts: unknown, op: ScriptOp): Promise<ScriptOpResult> {
		if (typeof runId !== 'string' || !/^[\w-]{1,100}$/.test(runId)) throw bad('Invalid run id.');
		if (!op || typeof op !== 'object') throw bad('Invalid script operation.');
		let run = this.#runs.get(runId);
		if (!run) {
			run = {
				id: runId,
				hosts: normalizeHosts(hosts),
				tabId: null,
				returnTo: null,
				recorded: [],
				nextId: 1,
				waiters: new Set(),
				lastUsed: Date.now()
			};
			this.#runs.set(runId, run);
		}
		run.lastUsed = Date.now();
		const page = await this.#page(run);
		this.#browser.touch(run.tabId);
		if (op.op !== 'goto') this.#inScope(run, page);
		return this.#dispatch(run, page, op);
	}

	async end(runId: unknown): Promise<{ ok: true }> {
		const run = typeof runId === 'string' ? this.#runs.get(runId) : undefined;
		if (!run) return { ok: true };
		this.#runs.delete(run.id);
		for (const wake of run.waiters) wake();
		await this.#uploads.end(run.id);
		if (run.tabId) this.#browser.release(run.tabId);
		if (run.tabId && this.#browser.tabs().some((tab) => tab.id === run.tabId)) {
			await this.#browser.closeTab(run.tabId).catch(() => {});
		}
		if (run.returnTo && this.#browser.tabs().some((tab) => tab.id === run.returnTo)) {
			await this.#browser.selectTab(run.returnTo).catch(() => {});
		}
		return { ok: true };
	}

	// ─── The run's tab ───────────────────────────────────────────────────────────────────

	async #page(run: Run): Promise<Page> {
		if (run.tabId) {
			if (!this.#browser.tabs().some((tab) => tab.id === run.tabId)) {
				throw new RpcFailure('NO_TAB', "The script's tab was closed.");
			}
			// Someone else selected another tab meanwhile: the run's tab comes back to the front
			if (this.#browser.activeId !== run.tabId) return this.#browser.selectTab(run.tabId);
			return this.#browser.page(run.tabId);
		}
		run.returnTo = this.#browser.activeId;
		const page = await this.#browser.newTab();
		run.tabId = this.#browser.idOf(page)!;
		// Never closed as idle while the run lives (an approval can keep it waiting)
		this.#browser.hold(run.tabId);
		// A background tab is throttled: no animation frames, no intersection observers, so
		// infinite feeds never load more and hovers time out. The run's tab is the visible one.
		await this.#browser.front(page);
		page.on('response', (response) => {
			if (!recordable(response.url(), response.request().resourceType(), run.hosts)) return;
			run.recorded.push({
				id: run.nextId++,
				url: scrubUrl(response.url()),
				status: response.status(),
				method: response.request().method(),
				response
			});
			if (run.recorded.length > MAX_RECORDED) run.recorded.shift();
			for (const wake of run.waiters) wake();
		});
		return page;
	}

	#inScope(run: Run, page: Page): void {
		const url = page.url();
		if (url === 'about:blank') return;
		let host = '';
		try {
			host = new URL(url).hostname;
		} catch {
			// not a web page
		}
		if (!host || !hostMatches(host, run.hosts)) {
			throw new RpcFailure(
				'BLOCKED_HOST',
				`The script's tab is on ${host || url}, outside its hosts (${run.hosts.join(', ')}).`
			);
		}
	}

	// ─── Operations ──────────────────────────────────────────────────────────────────────

	async #dispatch(run: Run, page: Page, op: ScriptOp): Promise<ScriptOpResult> {
		const tabId = run.tabId!;
		const done = (value: unknown): ScriptOpResult => ({
			status: 'done',
			value: sized(value),
			url: page.url()
		});
		const chain = (value: unknown): LocatorChain => validateChain(value);
		const act = (action: Parameters<Agent['act']>[0]) =>
			this.#agent.act(action, tabId, { view: false }).then((result) => fromAct(result, page));

		switch (op.op) {
			case 'goto': {
				if (typeof op.url !== 'string' || op.url.length > 2000) throw bad('Invalid URL.');
				const url = normalizeUrl(op.url);
				let parsed: URL;
				try {
					parsed = new URL(url);
				} catch {
					throw bad(`"${op.url}" is not a URL.`);
				}
				if (!['http:', 'https:'].includes(parsed.protocol)) throw bad('Only web pages.');
				if (!hostMatches(parsed.hostname, run.hosts)) {
					throw new RpcFailure(
						'BLOCKED_HOST',
						`${parsed.hostname} is not one of the script's hosts (${run.hosts.join(', ')}).`
					);
				}
				return act({ kind: 'navigate', url });
			}
			case 'history':
				if (!['back', 'forward', 'reload'].includes(op.direction)) throw bad('Invalid direction.');
				return act({ kind: 'history', direction: op.direction });
			case 'url':
				return done(page.url());
			case 'title':
				return done(await page.title());
			case 'wait':
				await page.waitForTimeout(clamp(op.ms, 0, 30_000, 1000));
				return done(null);
			case 'loadState': {
				const state = ['load', 'domcontentloaded', 'networkidle'].includes(op.state)
					? op.state
					: 'load';
				await page.waitForLoadState(state, { timeout: clamp(op.timeout, 0, MAX_WAIT_MS, 30_000) });
				return done(null);
			}
			case 'wheel':
				await this.#agent.serial(async () => {
					const { width, height } = await this.#browser.viewport();
					await page.mouse.move(width / 2, height / 2);
					await page.mouse.wheel(
						clamp(op.dx, -20_000, 20_000, 0),
						clamp(op.dy, -20_000, 20_000, 0)
					);
					await page.waitForTimeout(200);
				});
				return done(null);
			case 'press':
				if (typeof op.key !== 'string' || !op.key || op.key.length > 40) throw bad('Invalid key.');
				return act(
					op.locator === undefined
						? { kind: 'press', key: op.key }
						: { kind: 'press', key: op.key, locator: chain(op.locator) }
				);
			case 'click':
				return act({ kind: 'click', locator: chain(op.locator), double: op.double === true });
			case 'fill':
			case 'type':
				if (typeof op.text !== 'string' || op.text.length > 5000) throw bad('Invalid text.');
				return act({
					kind: 'type',
					locator: chain(op.locator),
					text: op.text,
					append: op.op === 'type'
				});
			case 'select':
				if (
					!Array.isArray(op.values) ||
					op.values.length === 0 ||
					op.values.some((value) => typeof value !== 'string')
				) {
					throw bad('selectOption takes one or more strings.');
				}
				return act({ kind: 'select', locator: chain(op.locator), values: op.values });
			case 'hover':
				await this.#agent.serial(() =>
					buildLocator(page, chain(op.locator)).hover({ timeout: READ_TIMEOUT_MS })
				);
				return done(null);
			case 'scrollIntoView':
				await buildLocator(page, chain(op.locator)).scrollIntoViewIfNeeded({
					timeout: READ_TIMEOUT_MS
				});
				return done(null);
			case 'waitFor': {
				const state = ['attached', 'detached', 'visible', 'hidden'].includes(op.state ?? '')
					? op.state
					: 'visible';
				await buildLocator(page, chain(op.locator)).waitFor({
					state,
					timeout: clamp(op.timeout, 0, MAX_WAIT_MS, 30_000)
				});
				return done(null);
			}
			case 'setInputFiles': {
				const locator = chain(op.locator);
				const urls = checkUploadList(op.urls);
				const { files, received } = await this.#uploads.prepare(run.id, urls, UPLOAD_WAIT_MS);
				if (!files) return done({ pending: true, received });
				return this.#agent
					.upload(
						locator,
						files.map((file) => file.path),
						tabId
					)
					.then((result) => fromAct(result, page));
			}
			case 'read':
				return done(await this.#read(page, op));
			case 'responses':
				return done(await this.#responses(run, op.after, op.wait));
			case 'responseBody':
				return done(await this.#body(run, page, op.id));
			default:
				throw bad(`Unknown script operation "${String((op as { op: unknown }).op)}".`);
		}
	}

	async #read(page: Page, op: Extract<ScriptOp, { op: 'read' }>): Promise<unknown> {
		if (!LOCATOR_READS.includes(op.read)) throw bad(`${String(op.read)}() is not available.`);
		const locator = buildLocator(page, validateChain(op.locator));
		const timeout = READ_TIMEOUT_MS;
		const secrets = await secretValues(page, this.#agent.guard.extraPaymentHosts);
		const clean = (value: string | null) => (value === null ? null : redact(value, secrets));
		switch (op.read) {
			case 'count':
				return locator.count();
			case 'isVisible':
				return locator.isVisible();
			case 'isChecked':
				return locator.isChecked({ timeout });
			case 'isEnabled':
				return locator.isEnabled({ timeout });
			case 'innerText':
				return clean(await locator.innerText({ timeout }));
			case 'textContent':
				return clean(await locator.textContent({ timeout }));
			case 'allInnerTexts':
				return (await locator.allInnerTexts()).map((value) => redact(value, secrets));
			case 'allTextContents':
				return (await locator.allTextContents()).map((value) => redact(value, secrets));
			case 'ariaSnapshot':
				return clean(await locator.ariaSnapshot({ timeout }));
			case 'getAttribute': {
				if (typeof op.name !== 'string' || !/^[\w:-]{1,100}$/.test(op.name)) {
					throw bad('getAttribute takes an attribute name.');
				}
				return clean(await locator.getAttribute(op.name, { timeout }));
			}
		}
	}

	async #responses(run: Run, after: unknown, wait: unknown): Promise<RecordedResponse[]> {
		const since = typeof after === 'number' && Number.isInteger(after) ? after : 0;
		const fresh = () =>
			run.recorded
				.filter((entry) => entry.id > since)
				.slice(0, MAX_LISTED)
				.map(({ id, url, status, method }) => ({ id, url, status, method }));
		const found = fresh();
		const ms = clamp(wait, 0, 5000, 0);
		if (found.length || ms === 0) return found;
		await new Promise<void>((resolve) => {
			const wake = () => {
				clearTimeout(timer);
				run.waiters.delete(wake);
				resolve();
			};
			const timer = setTimeout(wake, ms);
			run.waiters.add(wake);
		});
		return fresh();
	}

	async #body(run: Run, page: Page, id: unknown): Promise<unknown> {
		const entry = run.recorded.find((candidate) => candidate.id === id);
		if (!entry) throw bad('No recorded response with this id (it may have been dropped).');
		const type = (await entry.response.headerValue('content-type').catch(() => null)) ?? '';
		if (!/json/i.test(type)) {
			throw bad(`The response is ${type || 'not typed'}, not JSON: only JSON bodies are readable.`);
		}
		const body = await entry.response.body().catch(() => {
			throw bad('The body of this response is no longer available (the page moved on).');
		});
		if (body.length > MAX_BODY_BYTES) {
			throw bad(`The response body is too large (${body.length} bytes).`);
		}
		const secrets = await secretValues(page, this.#agent.guard.extraPaymentHosts);
		const text = redact(body.toString('utf8'), secrets).replace(/^\)\]\}',?\s*/, '');
		try {
			return JSON.parse(text);
		} catch {
			throw bad('The response body is not valid JSON.');
		}
	}
}
