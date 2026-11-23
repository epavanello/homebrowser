/**
 * The browser: one persistent Chrome profile, headful on a virtual display (Xvfb), driven
 * through patchright (Playwright with the automation leaks patched: no `Runtime.enable`, no
 * `navigator.webdriver`, isolated evaluation worlds).
 *
 * Tabs get short stable ids (`t1`, `t2`, …). The active tab is the one the live view shows and
 * the default target of agent actions; a popup or new tab becomes active when it opens. Each
 * tab remembers when it was last used (agent actions, the owner's input in the live view):
 * idle ones are closed at the agent's next request (`closeIdle`, policy in `tabs.ts`).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type BrowserContext, type CDPSession, type Page } from 'patchright';
import type { BrowserState, TabInfo } from 'protocol';
import type { Config } from './config.ts';
import { RpcFailure } from './errors.ts';
import { tabsToClose } from './tabs.ts';

/**
 * Profile preferences that keep secrets out of the profile, applied before every launch (the
 * container also enforces them as Chrome policies; natively, system policies would touch the
 * owner's own Chrome, so the profile carries them).
 */
const HARDENED_PREFS = {
	credentials_enable_service: false,
	credentials_enable_autosignin: false,
	profile: { password_manager_enabled: false, password_manager_leak_detection: false },
	autofill: { credit_card_enabled: false, profile_enabled: false },
	payments: { can_make_payment_enabled: false },
	signin: { allowed: false },
	translate: { enabled: false }
};

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

function merge(target: Json, source: Json): Json {
	for (const [key, value] of Object.entries(source)) {
		target[key] =
			isObject(value) && isObject(target[key]) ? merge(target[key] as Json, value) : value;
	}
	return target;
}

export function hardenProfile(profileDir: string): void {
	const dir = join(profileDir, 'Default');
	mkdirSync(dir, { recursive: true });
	const file = join(dir, 'Preferences');
	let prefs: Json = {};
	try {
		prefs = JSON.parse(readFileSync(file, 'utf8')) as Json;
	} catch {
		// First run, or a profile Chrome will rebuild
	}
	writeFileSync(file, JSON.stringify(merge(prefs, HARDENED_PREFS)));
}

/** First free X display from :99 (a desktop may already use some) */
function freeDisplay(): string {
	for (let n = 99; n < 199; n++) if (!existsSync(`/tmp/.X11-unix/X${n}`)) return `:${n}`;
	return ':99';
}

export class HomeBrowser {
	#context: BrowserContext | null = null;
	#xvfb: ChildProcess | null = null;
	#ids = new WeakMap<Page, string>();
	#pages = new Map<string, Page>();
	#activeId: string | null = null;
	#nextId = 1;
	/** When each tab was last used, by the agent or the owner */
	#lastActive = new Map<string, number>();
	/** Tabs that are never closed as idle (running scripts), with how many holders */
	#held = new Map<string, number>();
	#stateTimer: NodeJS.Timeout | null = null;
	/** A CDP session per tab for its loading state and session history (the live view's buttons) */
	#navSessions = new Map<string, CDPSession>();
	#loading = new Set<string>();
	#history = new Map<string, { canGoBack: boolean; canGoForward: boolean }>();
	#listeners = new Set<(state: BrowserState) => void>();
	#activeListeners = new Set<(page: Page | null) => void>();
	readonly config: Config;
	version = 'unknown';

	constructor(config: Config) {
		this.config = config;
	}

	async start(): Promise<void> {
		const { config } = this;
		if (config.startXvfb) await this.#startXvfb();
		mkdirSync(config.profileDir, { recursive: true });
		// A crash leaves Chrome's lock behind and the next launch refuses the profile
		for (const lock of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) {
			rmSync(join(config.profileDir, lock), { force: true });
		}
		hardenProfile(config.profileDir);
		// A virtual display is ours alone: full screen. On a real desktop, an ordinary window.
		// On Xvfb, X11 only: with WAYLAND_DISPLAY in the environment (a desktop session) Chrome
		// would otherwise open on the machine's own screen
		const windowArgs = config.startXvfb
			? ['--kiosk', '--window-position=0,0', '--ozone-platform=x11']
			: [`--window-position=${config.hideWindow ? '-10000,-10000' : '40,40'}`];
		const env = { ...process.env };
		if (config.startXvfb) delete env.WAYLAND_DISPLAY;
		const { width, height } = config.screen;
		this.#context = await chromium.launchPersistentContext(config.profileDir, {
			executablePath: config.browserPath,
			headless: false,
			// The window IS the viewport (no emulation): sizes stay consistent like a real browser
			viewport: null,
			locale: config.locale,
			// Downloads are cancelled: nothing lands on the machine because a page asked
			acceptDownloads: false,
			env,
			args: [
				...windowArgs,
				`--window-size=${width},${height}`,
				'--no-first-run',
				'--no-default-browser-check',
				'--password-store=basic',
				'--disable-dev-shm-usage',
				`--lang=${config.locale}`
			]
		});
		this.version = this.#context.browser()?.version() ?? 'chrome';
		this.#context.on('page', (page) => this.#adopt(page, true));
		for (const page of this.#context.pages()) this.#adopt(page, false);
		if (this.#pages.size === 0) await this.#context.newPage();
		const first = [...this.#pages.keys()][0]!;
		this.#activeId ??= first;
		const page = this.#pages.get(first)!;
		if (page.url() === 'about:blank' && config.homeUrl !== 'about:blank') {
			await page.goto(config.homeUrl).catch(() => {});
		}
		this.#context.on('close', () => {
			if (this.#stopping) return;
			console.error('[browser] closed, exiting so the service restarts it');
			process.exit(1);
		});
	}

	#stopping = false;

	async stop(): Promise<void> {
		this.#stopping = true;
		await this.#context?.close().catch(() => {});
		this.#xvfb?.kill();
	}

	async #startXvfb(): Promise<void> {
		const { width, height } = this.config.screen;
		const display = freeDisplay();
		process.env.DISPLAY = display;
		this.#xvfb = spawn(
			'Xvfb',
			[display, '-screen', '0', `${width}x${height}x24`, '-nolisten', 'tcp'],
			{
				stdio: 'ignore'
			}
		);
		this.#xvfb.on('error', () => {
			console.error(
				'[xvfb] not found. Install it (Debian/Ubuntu: sudo apt install xvfb) or set DISPLAY.'
			);
			process.exit(1);
		});
		// Whatever ends the daemon, its display goes with it
		const xvfb = this.#xvfb;
		process.once('exit', () => xvfb.kill());
		this.#xvfb.on('exit', (code) => {
			if (this.#stopping) return;
			console.error(`[xvfb] exited (${code}), exiting`);
			process.exit(1);
		});
		await new Promise((resolve) => setTimeout(resolve, 500));
	}

	#adopt(page: Page, activate: boolean): void {
		if (this.#ids.has(page)) return;
		void this.#hide(page);
		const id = `t${this.#nextId++}`;
		this.#ids.set(page, id);
		this.#pages.set(id, page);
		this.#lastActive.set(id, Date.now());
		page.on('close', () => {
			this.#pages.delete(id);
			this.#lastActive.delete(id);
			this.#held.delete(id);
			this.#navSessions.delete(id);
			this.#loading.delete(id);
			this.#history.delete(id);
			if (this.#activeId === id) {
				const next = [...this.#pages.keys()].at(-1) ?? null;
				this.#activeId = next;
				this.#emitActive();
			}
			this.#emitState();
		});
		page.on('framenavigated', (frame) => {
			if (frame === page.mainFrame()) this.#emitState();
		});
		page.on('load', () => this.#emitState());
		page.on('domcontentloaded', () => this.#emitState());
		if (activate || this.#activeId === null) this.#setActive(id);
		this.#emitState();
		void this.#watchLoading(id, page);
	}

	/**
	 * Loading as Chrome's own spinner sees it: from the moment the main frame starts loading
	 * (a click, a reload, before anything commits) until it stops (loaded, failed or stopped).
	 */
	async #watchLoading(id: string, page: Page): Promise<void> {
		try {
			const session = await page.context().newCDPSession(page);
			const { frameTree } = await session.send('Page.getFrameTree');
			const main = frameTree.frame.id;
			const set = (loading: boolean) => {
				if (this.#loading.has(id) === loading) return;
				if (loading) this.#loading.add(id);
				else this.#loading.delete(id);
				this.#emitState();
			};
			session.on('Page.frameStartedLoading', ({ frameId }) => frameId === main && set(true));
			session.on('Page.frameStoppedLoading', ({ frameId }) => frameId === main && set(false));
			// Same-document navigations (pushState) change the history without loading
			session.on('Page.navigatedWithinDocument', ({ frameId }) => {
				if (frameId === main) this.#emitState();
			});
			await session.send('Page.enable');
			if (!this.#pages.has(id)) return void session.detach().catch(() => {});
			this.#navSessions.set(id, session);
			this.#emitState();
		} catch {
			// A page closing meanwhile
		}
	}

	/** Stops loading the tab (default: the active one), like Chrome's ✕ */
	async stopLoading(tabId?: string): Promise<void> {
		const id = tabId ?? this.#activeId;
		const session = id ? this.#navSessions.get(id) : undefined;
		await session?.send('Page.stopLoading').catch(() => {});
	}

	// ─── Tabs ───────────────────────────────────────────────────────────────────────────

	idOf(page: Page): string | undefined {
		return this.#ids.get(page);
	}

	get activeId(): string | null {
		return this.#activeId;
	}

	/** The tab `tabId`, or the active one */
	page(tabId?: string): Page {
		const id = tabId ?? this.#activeId;
		const page = id ? this.#pages.get(id) : undefined;
		if (!page) {
			throw new RpcFailure('NO_TAB', tabId ? `No tab ${tabId}. List tabs first.` : 'No open tab.');
		}
		return page;
	}

	activePage(): Page | null {
		return this.#activeId ? (this.#pages.get(this.#activeId) ?? null) : null;
	}

	async newTab(url?: string): Promise<Page> {
		if (!this.#context) throw new RpcFailure('BROWSER', 'The browser is not running.');
		const page = await this.#context.newPage();
		const id = this.#ids.get(page)!;
		this.#setActive(id);
		if (url) await page.goto(url, { waitUntil: 'domcontentloaded' });
		return page;
	}

	async selectTab(tabId: string): Promise<Page> {
		const page = this.page(tabId);
		this.#setActive(tabId);
		await this.front(page);
		return page;
	}

	/**
	 * The page as Chrome's foreground tab (a background tab is throttled). With hideWindow, the
	 * window goes back to minimized: bringing a tab forward restores it on macOS.
	 */
	async front(page: Page): Promise<void> {
		await page.bringToFront().catch(() => {});
		await this.#hide(page);
	}

	/**
	 * hideWindow: minimize the page's window. A minimized window still renders (the page stays
	 * `visible`, animation frames and screenshots keep going), unlike a headless browser.
	 */
	async #hide(page: Page): Promise<void> {
		if (!this.config.hideWindow || this.config.startXvfb) return;
		try {
			const cdp = await page.context().newCDPSession(page);
			const { windowId } = await cdp.send('Browser.getWindowForTarget');
			await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'minimized' } });
			await cdp.detach();
		} catch {
			// A page closing meanwhile
		}
	}

	async closeTab(tabId?: string): Promise<void> {
		const page = this.page(tabId);
		if (this.#pages.size === 1) {
			// Never end with no tab: the live view and the agent always have a page
			await page.goto('about:blank');
			return;
		}
		await page.close();
	}

	/** The tab (default: the active one) is in use now */
	touch(tabId?: string | null): void {
		const id = tabId ?? this.#activeId;
		if (id && this.#pages.has(id)) this.#lastActive.set(id, Date.now());
	}

	/** Keeps a tab open whatever its idle time (a script's run), until `release` */
	hold(tabId: string): void {
		this.#held.set(tabId, (this.#held.get(tabId) ?? 0) + 1);
	}

	release(tabId: string): void {
		const count = (this.#held.get(tabId) ?? 0) - 1;
		if (count > 0) this.#held.set(tabId, count);
		else this.#held.delete(tabId);
	}

	/**
	 * Closes tabs idle for too long, then the least recently used ones over the tab limit. Never
	 * the active tab, the last one, a held one or one in `keep` (pending approvals). Returns the
	 * ids closed, so the agent is told.
	 */
	async closeIdle(keep: Iterable<string> = []): Promise<string[]> {
		const kept = new Set([...keep, ...this.#held.keys()]);
		if (this.#activeId) kept.add(this.#activeId);
		const ids = tabsToClose(
			[...this.#pages.keys()].map((id) => ({ id, lastActive: this.#lastActive.get(id) ?? 0 })),
			{ now: Date.now(), keep: kept }
		);
		const closed: string[] = [];
		for (const id of ids) {
			const page = this.#pages.get(id);
			if (!page) continue;
			await page.close().catch(() => {});
			closed.push(id);
		}
		return closed;
	}

	#setActive(id: string): void {
		if (this.#activeId === id) return;
		this.#activeId = id;
		this.#emitActive();
		this.#emitState();
	}

	// ─── State ──────────────────────────────────────────────────────────────────────────

	tabs(): TabInfo[] {
		return [...this.#pages.entries()].map(([id, page]) => ({
			id,
			url: page.url(),
			title: this.#titles.get(id) ?? '',
			active: id === this.#activeId,
			...(this.#navSessions.has(id) ? { loading: this.#loading.has(id) } : {}),
			...this.#history.get(id)
		}));
	}

	#titles = new Map<string, string>();

	async state(): Promise<BrowserState> {
		await Promise.all(
			[...this.#pages.entries()].map(async ([id, page]) => {
				const session = this.#navSessions.get(id);
				const [title, history] = await Promise.all([
					// A loading page answers only once its new document is there: keep the
					// last title meanwhile (a load ends with a new state)
					this.#loading.has(id)
						? (this.#titles.get(id) ?? '')
						: withTimeout(page.title(), 2000, this.#titles.get(id) ?? ''),
					session
						? withTimeout(
								session.send('Page.getNavigationHistory').then(({ currentIndex, entries }) => ({
									canGoBack: currentIndex > 0,
									canGoForward: currentIndex < entries.length - 1
								})),
								2000,
								this.#history.get(id) ?? null
							)
						: null
				]);
				this.#titles.set(id, title);
				if (history && this.#pages.has(id)) this.#history.set(id, history);
			})
		);
		// A loading page answers only once its new document is there: the last size meanwhile
		const loading = this.#activeId !== null && this.#loading.has(this.#activeId);
		const viewport = loading && this.#lastViewport ? this.#lastViewport : await this.viewport();
		return { tabs: this.tabs(), activeTabId: this.#activeId, viewport };
	}

	async viewport(): Promise<{ width: number; height: number }> {
		const page = this.activePage();
		if (!page) return this.config.screen;
		const size = await withTimeout(
			page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight })),
			2000,
			null
		);
		if (size) this.#lastViewport = size;
		return size ?? this.config.screen;
	}

	#lastViewport: { width: number; height: number } | null = null;

	onState(listener: (state: BrowserState) => void): () => void {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}

	onActiveChange(listener: (page: Page | null) => void): () => void {
		this.#activeListeners.add(listener);
		return () => this.#activeListeners.delete(listener);
	}

	/** Coalesced: a navigation fires several events in a few milliseconds */
	#emitState(): void {
		if (this.#stateTimer) return;
		this.#stateTimer = setTimeout(async () => {
			this.#stateTimer = null;
			const state = await this.state();
			for (const listener of this.#listeners) listener(state);
		}, 150);
	}

	#emitActive(): void {
		const page = this.activePage();
		for (const listener of this.#activeListeners) listener(page);
	}
}

/**
 * A page busy with a long script or a modal dialog never answers `title()` or `evaluate()`:
 * state must not wait for it (the relay would see the daemon as silent).
 */
export function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
	return new Promise((resolve) => {
		const timer = setTimeout(() => resolve(fallback), ms);
		promise.then(
			(value) => {
				clearTimeout(timer);
				resolve(value);
			},
			() => {
				clearTimeout(timer);
				resolve(fallback);
			}
		);
	});
}
