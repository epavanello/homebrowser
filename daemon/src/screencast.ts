/**
 * The live view: a CDP screencast of the active tab (JPEG frames sent only when the page
 * repaints) and the human's input replayed through `Input.dispatch*Event`, which Chrome treats
 * as trusted user input.
 *
 * Flow control: a frame is acknowledged (so Chrome sends the next one) only once the relay
 * socket has drained, so a slow link lowers the frame rate instead of building a backlog.
 */
import type { CDPSession, Page } from 'patchright';
import { encodeFrame, type HumanInput, type MouseButton } from 'protocol';
import type { HomeBrowser } from './browser.ts';

type FrameOptions = { maxWidth: number; maxHeight: number; quality: number };

type ScreencastFrame = {
	data: string;
	sessionId: number;
	metadata: { deviceWidth: number; deviceHeight: number };
};

const BUTTON_BITS: Record<MouseButton, number> = { none: 0, left: 1, right: 2, middle: 4 };
/** Above this many queued bytes on the relay socket, frames wait */
const MAX_BUFFERED = 512 * 1024;

export class LiveView {
	#browser: HomeBrowser;
	#send: (frame: Uint8Array) => void;
	#buffered: () => number;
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

	get running(): boolean {
		return this.#options !== null;
	}

	async start(options: FrameOptions): Promise<void> {
		this.#options = options;
		await this.#attach();
	}

	async stop(): Promise<void> {
		this.#options = null;
		await this.#detach();
	}

	/** (Re)attaches to the active tab, serialised so quick tab switches cannot interleave */
	#attach(): Promise<void> {
		this.#switching = this.#switching
			.then(async () => {
				await this.#detach();
				const page = this.#browser.activePage();
				const options = this.#options;
				if (!page || !options) return;
				const session = await page.context().newCDPSession(page);
				this.#session = session;
				this.#page = page;
				session.on(
					'Page.screencastFrame',
					(frame: ScreencastFrame) => void this.#onFrame(session, page, frame)
				);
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

	async input(input: HumanInput): Promise<void> {
		switch (input.type) {
			case 'nav': {
				const page = this.#browser.activePage();
				if (!page) return;
				const options = { waitUntil: 'commit' as const, timeout: 30_000 };
				if (input.action === 'back') await page.goBack(options).catch(() => {});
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
