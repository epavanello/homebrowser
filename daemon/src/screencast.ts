/**
 * The live view: a CDP screencast of the active tab (JPEG frames sent only when the page
 * repaints) and the human's input replayed through `Input.dispatch*Event`, which Chrome treats
 * as trusted user input.
 *
 * Flow control: a frame is acknowledged (so Chrome sends the next one) only once the relay
 * socket has drained, so a slow link lowers the frame rate instead of building a backlog.
 */
import type { CDPSession, Page } from 'patchright';
import {
	encodeFrame,
	VIEWPORT_LIMITS,
	ZOOM_LEVELS,
	type FieldBox,
	type HumanInput,
	type MouseButton
} from 'protocol';
import type { HomeBrowser } from './browser.ts';

type FrameOptions = { maxWidth: number; maxHeight: number; quality: number };

type ScreencastFrame = {
	data: string;
	sessionId: number;
	metadata: { deviceWidth: number; deviceHeight: number };
};

const BUTTON_BITS: Record<MouseButton, number> = { none: 0, left: 1, right: 2, middle: 4 };
/** Field positions are re-scanned at most this often while someone watches */
const FIELD_SCAN_MS = 600;

/**
 * Visible editable fields of one frame (shadow DOM included), in CSS px of that frame's
 * viewport. Runs inside the page (isolated world).
 */
function editableBoxes(): { x: number; y: number; width: number; height: number }[] {
	const textTypes = new Set([
		'',
		'text',
		'email',
		'password',
		'search',
		'tel',
		'url',
		'number',
		'date',
		'datetime-local',
		'month',
		'time',
		'week'
	]);
	const boxes: { x: number; y: number; width: number; height: number }[] = [];
	const visit = (root: Document | ShadowRoot) => {
		for (const el of root.querySelectorAll('*')) {
			if (el.shadowRoot) visit(el.shadowRoot);
			const tag = el.tagName;
			const editable =
				(tag === 'INPUT' && textTypes.has(((el as HTMLInputElement).type || '').toLowerCase())) ||
				tag === 'TEXTAREA' ||
				(el as HTMLElement).isContentEditable;
			if (!editable || (el as HTMLInputElement).disabled || (el as HTMLInputElement).readOnly)
				continue;
			const rect = el.getBoundingClientRect();
			if (rect.width < 4 || rect.height < 4) continue;
			if (rect.bottom < 0 || rect.right < 0 || rect.top > innerHeight || rect.left > innerWidth)
				continue;
			boxes.push({ x: rect.left, y: rect.top, width: rect.width, height: rect.height });
			if (boxes.length >= 200) return;
		}
	};
	visit(document);
	return boxes;
}

/** The link under the pointer is looked up at most this often while the mouse moves */
const LINK_PROBE_MS = 120;

/**
 * The link at a point of the viewport (CSS px), through open shadow roots, as the absolute URL
 * a browser's status bubble shows; null when there is none or it is not a web URL. Runs inside
 * the page (isolated world).
 */
function linkAt([x, y]: [number, number]): string | null {
	let el: Element | null = document.elementFromPoint(x, y);
	while (el?.shadowRoot) {
		const inner = el.shadowRoot.elementFromPoint(x, y);
		if (!inner || inner === el) break;
		el = inner;
	}
	for (let node: Node | null = el; node;) {
		if (node instanceof Element && (node.localName === 'a' || node.localName === 'area')) {
			const href = (node as HTMLAnchorElement).href;
			if (typeof href === 'string' && href) {
				return /^https?:/i.test(href) ? href.slice(0, 2000) : null;
			}
		}
		node = node.parentNode ?? (node instanceof ShadowRoot ? node.host : null);
	}
	return null;
}

/** Above this many queued bytes on the relay socket, frames wait */
const MAX_BUFFERED = 512 * 1024;

export class LiveView {
	#browser: HomeBrowser;
	#send: (frame: Uint8Array) => void;
	#buffered: () => number;
	#sendFields: (tabId: string, fields: FieldBox[]) => void = () => {};
	#sendLink: (tabId: string, url: string | null) => void = () => {};
	/** The last link sent, and the pointer position still to probe */
	#lastLink: string | null = null;
	#probeAt: { x: number; y: number } | null = null;
	#probeTimer: NodeJS.Timeout | null = null;
	#watched = new WeakSet<Page>();
	#lastScan = 0;
	#scanTimer: NodeJS.Timeout | null = null;
	#lastFields = '';
	/** Viewport fitted to a viewer's screen, applied to whichever tab is active */
	#fitted: { width: number; height: number } | null = null;
	/** Page zoom chosen by a viewer (1 = normal), applied like the fit */
	#zoom = 1;
	#options: FrameOptions | null = null;
	#session: CDPSession | null = null;
	#page: Page | null = null;
	#seq = 0;
	#size = { width: 1280, height: 800 };
	#buttons = 0;
	#switching: Promise<void> = Promise.resolve();

	constructor(browser: HomeBrowser, send: (frame: Uint8Array) => void, buffered: () => number) {
		this.#browser = browser;
		this.#send = send;
		this.#buffered = buffered;
		browser.onActiveChange(() => {
			if (this.#options) void this.#attach();
		});
	}

	/** Where editable-field positions go (the relay link) */
	onFields(send: (tabId: string, fields: FieldBox[]) => void): void {
		this.#sendFields = send;
	}

	/** Where the URL of the link under the pointer goes (the relay link) */
	onLink(send: (tabId: string, url: string | null) => void): void {
		this.#sendLink = send;
	}

	/** Throttled: one probe every LINK_PROBE_MS at most, always at the latest position */
	#scheduleProbe(x: number, y: number): void {
		if (!this.#options) return;
		this.#probeAt = { x, y };
		if (this.#probeTimer) return;
		this.#probeTimer = setTimeout(() => void this.#probe(), LINK_PROBE_MS);
	}

	async #probe(): Promise<void> {
		const at = this.#probeAt;
		this.#probeAt = null;
		const page = this.#page;
		const url =
			at && page
				? await page
						.mainFrame()
						.evaluate(linkAt, [at.x, at.y] as [number, number])
						.catch(() => null)
				: null;
		this.#probeTimer = null;
		if (page === this.#page) this.#setLink(url);
		// The pointer moved meanwhile: look again where it is now
		const next = this.#probeAt as { x: number; y: number } | null;
		if (next) this.#scheduleProbe(next.x, next.y);
	}

	#setLink(url: string | null): void {
		if (url === this.#lastLink) return;
		this.#lastLink = url;
		this.#sendLink(this.#page ? (this.#browser.idOf(this.#page) ?? '') : '', url);
	}

	/** Coalesced: at most one scan every FIELD_SCAN_MS, and one shortly after the last change */
	#scheduleScan(): void {
		if (!this.#options || this.#scanTimer) return;
		const wait = Math.max(0, FIELD_SCAN_MS - (Date.now() - this.#lastScan));
		this.#scanTimer = setTimeout(() => {
			this.#scanTimer = null;
			this.#lastScan = Date.now();
			void this.#scanFields();
		}, wait);
	}

	async #scanFields(): Promise<void> {
		const page = this.#page;
		if (!page || !this.#options) return;
		const { width, height } = this.#size;
		const fields: FieldBox[] = [];
		for (const frame of page.frames()) {
			// Offset of the frame inside the page (0 for the main frame)
			let offset = { x: 0, y: 0 };
			if (frame !== page.mainFrame()) {
				const box = await frame
					.frameElement()
					.then((element) => element.boundingBox())
					.catch(() => null);
				if (!box) continue;
				offset = { x: box.x, y: box.y };
			}
			const boxes = await frame.evaluate(editableBoxes).catch(() => []);
			for (const box of boxes) {
				fields.push({
					x: (box.x + offset.x) / width,
					y: (box.y + offset.y) / height,
					width: box.width / width,
					height: box.height / height
				});
			}
		}
		const key = JSON.stringify(fields);
		if (key === this.#lastFields) return;
		this.#lastFields = key;
		this.#sendFields(this.#browser.idOf(page) ?? '', fields);
	}

	get running(): boolean {
		return this.#options !== null;
	}

	async start(options: FrameOptions): Promise<void> {
		this.#options = options;
		await this.#attach();
	}

	async stop(): Promise<void> {
		this.#options = null;
		this.#lastFields = '';
		this.#lastLink = null;
		// Nobody watches any more: the agent works in the normal window again
		const changed = this.#fitted !== null || this.#zoom !== 1;
		this.#fitted = null;
		this.#zoom = 1;
		if (changed && this.#session) await this.#applyView(this.#session);
		await this.#detach();
	}

	/** (Re)attaches to the active tab, serialised so quick tab switches cannot interleave */
	#attach(): Promise<void> {
		this.#switching = this.#switching
			.then(async () => {
				await this.#detach();
				// Another tab: no link under the pointer until it moves
				this.#setLink(null);
				const page = this.#browser.activePage();
				const options = this.#options;
				if (!page || !options) return;
				if (!this.#watched.has(page)) {
					this.#watched.add(page);
					// A new document: the old link is gone from under the pointer
					page.on('framenavigated', (frame) => {
						if (frame === page.mainFrame() && page === this.#page) this.#setLink(null);
					});
				}
				const session = await page.context().newCDPSession(page);
				this.#session = session;
				this.#page = page;
				session.on(
					'Page.screencastFrame',
					(frame: ScreencastFrame) => void this.#onFrame(session, page, frame)
				);
				if (this.#fitted || this.#zoom !== 1) await this.#applyView(session);
				await session.send('Page.startScreencast', {
					format: 'jpeg',
					quality: options.quality,
					maxWidth: options.maxWidth,
					maxHeight: options.maxHeight,
					everyNthFrame: 1
				});
			})
			.catch((cause) =>
				console.error('[live] attach failed', cause instanceof Error ? cause.message : cause)
			);
		return this.#switching;
	}

	async #detach(): Promise<void> {
		const session = this.#session;
		this.#session = null;
		this.#page = null;
		if (!session) return;
		await session.send('Page.stopScreencast').catch(() => {});
		await session.detach().catch(() => {});
	}

	async #onFrame(session: CDPSession, page: Page, frame: ScreencastFrame): Promise<void> {
		if (session !== this.#session) return;
		this.#size = { width: frame.metadata.deviceWidth, height: frame.metadata.deviceHeight };
		const tabId = this.#browser.idOf(page) ?? '';
		this.#send(
			encodeFrame(
				{ tabId, seq: ++this.#seq, width: this.#size.width, height: this.#size.height },
				Buffer.from(frame.data, 'base64')
			)
		);
		for (let waited = 0; this.#buffered() > MAX_BUFFERED && waited < 2000; waited += 20) {
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
		await session.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => {});
		// The page repainted: fields may have moved (scroll, a modal, a new page)
		this.#scheduleScan();
	}

	/** A session on the active tab for input, even when nobody watches the frames */
	async #inputSession(): Promise<CDPSession | null> {
		const page = this.#browser.activePage();
		if (!page) return null;
		if (this.#session && this.#page === page) return this.#session;
		if (this.#inputCache?.page === page) return this.#inputCache.session;
		const session = await page.context().newCDPSession(page);
		this.#inputCache = { page, session };
		page.once('close', () => {
			if (this.#inputCache?.page === page) this.#inputCache = null;
		});
		return session;
	}

	#inputCache: { page: Page; session: CDPSession } | null = null;

	/**
	 * Device-metrics override from the fit and the page zoom: the page lays out for the fitted
	 * CSS size (or the window's) divided by the zoom, drawn at the zoom's pixel ratio, which is
	 * what Chrome's own zoom does. The screen reported to the page grows to contain the
	 * viewport, so sizes stay consistent. Neither set: no override.
	 */
	async #applyView(session: CDPSession) {
		const zoom = this.#zoom;
		if (!this.#fitted && zoom === 1) {
			await session.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
			return;
		}
		const window = zoom === 1 && this.#fitted ? null : await this.#windowMetrics(session);
		const base = this.#fitted ?? window!;
		const width = Math.round(base.width / zoom);
		const height = Math.round(base.height / zoom);
		const screen = this.#browser.config.screen;
		await session
			.send('Emulation.setDeviceMetricsOverride', {
				width,
				height,
				deviceScaleFactor: window ? window.ratio * zoom : 0,
				mobile: false,
				screenWidth: Math.max(screen.width, width),
				screenHeight: Math.max(screen.height, height)
			})
			.catch(() => {});
	}

	/** The browser window's own viewport (CSS px) and pixel ratio, without any override */
	async #windowMetrics(session: CDPSession) {
		await session.send('Emulation.clearDeviceMetricsOverride').catch(() => {});
		const metrics = await session.send('Page.getLayoutMetrics').catch(() => null);
		const css = metrics?.cssLayoutViewport;
		if (!metrics || !css?.clientWidth) return { ...this.#browser.config.screen, ratio: 1 };
		return {
			width: css.clientWidth,
			height: css.clientHeight,
			ratio: metrics.layoutViewport.clientWidth / css.clientWidth || 1
		};
	}

	async input(input: HumanInput): Promise<void> {
		// The owner is using the tab they see: it is not idle
		if (input.type !== 'viewport' && input.type !== 'zoom') this.#browser.touch();
		switch (input.type) {
			case 'viewport': {
				const clamp = (value: number) =>
					Math.round(Math.min(VIEWPORT_LIMITS.max, Math.max(VIEWPORT_LIMITS.min, value)));
				this.#fitted =
					input.width && input.height
						? { width: clamp(input.width), height: clamp(input.height) }
						: null;
				const session = await this.#inputSession();
				if (session) await this.#applyView(session);
				this.#lastFields = '';
				this.#scheduleScan();
				return;
			}
			case 'zoom': {
				const nearest = ZOOM_LEVELS.reduce((best, level) =>
					Math.abs(level - input.level) < Math.abs(best - input.level) ? level : best
				);
				if (nearest === this.#zoom) return;
				this.#zoom = nearest;
				const session = await this.#inputSession();
				if (session) await this.#applyView(session);
				this.#lastFields = '';
				this.#scheduleScan();
				return;
			}
			case 'nav': {
				const page = this.#browser.activePage();
				if (!page) return;
				const options = { waitUntil: 'commit' as const, timeout: 30_000 };
				if (input.action === 'stop') await this.#browser.stopLoading();
				else if (input.action === 'back') await page.goBack(options).catch(() => {});
				else if (input.action === 'forward') await page.goForward(options).catch(() => {});
				else await page.reload(options).catch(() => {});
				return;
			}
			case 'go': {
				const page = this.#browser.activePage();
				await page?.goto(input.url, { waitUntil: 'commit', timeout: 30_000 }).catch(() => {});
				return;
			}
			case 'tab': {
				if (input.action === 'new') await this.#browser.newTab().catch(() => {});
				else if (input.action === 'select' && input.tabId)
					await this.#browser.selectTab(input.tabId).catch(() => {});
				else if (input.action === 'close')
					await this.#browser.closeTab(input.tabId).catch(() => {});
				return;
			}
		}
		const session = await this.#inputSession();
		if (!session) return;
		const { width, height } = this.#size;
		switch (input.type) {
			case 'mouse': {
				const x = clamp(input.x) * width;
				const y = clamp(input.y) * height;
				if (input.event === 'down') this.#buttons |= BUTTON_BITS[input.button];
				if (input.event === 'up') this.#buttons &= ~BUTTON_BITS[input.button];
				await session.send('Input.dispatchMouseEvent', {
					type:
						input.event === 'down'
							? 'mousePressed'
							: input.event === 'up'
								? 'mouseReleased'
								: 'mouseMoved',
					x,
					y,
					button: input.event === 'move' ? buttonOf(this.#buttons) : input.button,
					buttons: this.#buttons,
					clickCount: input.clickCount,
					modifiers: input.modifiers
				});
				// Mouse only: touch viewers send no hover, and a press may navigate
				if (input.event === 'move' && this.#buttons === 0) this.#scheduleProbe(x, y);
				return;
			}
			case 'wheel':
				await session.send('Input.dispatchMouseEvent', {
					type: 'mouseWheel',
					x: clamp(input.x) * width,
					y: clamp(input.y) * height,
					deltaX: input.deltaX,
					deltaY: input.deltaY,
					modifiers: input.modifiers
				});
				// Scrolling moves the page under a still pointer
				this.#scheduleProbe(clamp(input.x) * width, clamp(input.y) * height);
				return;
			case 'key': {
				const printable = input.key.length === 1 && (input.modifiers & (2 | 4)) === 0;
				const text = printable ? input.key : input.key === 'Enter' ? '\r' : undefined;
				await session.send('Input.dispatchKeyEvent', {
					type: input.event === 'up' ? 'keyUp' : text ? 'keyDown' : 'rawKeyDown',
					key: input.key,
					code: input.code,
					windowsVirtualKeyCode: input.keyCode,
					nativeVirtualKeyCode: input.keyCode,
					modifiers: input.modifiers,
					...(text && input.event === 'down' ? { text, unmodifiedText: text } : {})
				});
				return;
			}
			case 'text':
				await session.send('Input.insertText', { text: input.text });
				return;
		}
	}
}

const clamp = (value: number) => Math.min(1, Math.max(0, value));

function buttonOf(bits: number): MouseButton {
	if (bits & 1) return 'left';
	if (bits & 2) return 'right';
	if (bits & 4) return 'middle';
	return 'none';
}
