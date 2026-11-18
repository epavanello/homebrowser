/**
 * Wire protocol between the relay (public, VPS) and the daemon (on each of the user's machines).
 *
 * The daemon dials OUT to the relay (`wss://<relay>/daemon`) with a bearer token: nothing on the
 * user's network listens for connections. One WebSocket carries:
 * - JSON text frames: RPC calls from the relay (`call` → `result`), human input from the live
 *   view (`input`, fire-and-forget) and browser state pushed by the daemon (`state`);
 * - binary frames: screencast frames (JPEG), encoded with `encodeFrame` / `decodeFrame`.
 *
 * The relay is trusted by the daemon (it authenticated with the token), but approvals are bound
 * daemon-side: an action that needs the human's confirmation is parked in the daemon under a
 * `pendingId`, and only `confirm(pendingId)` runs exactly that action. The relay cannot alter
 * what was reviewed.
 */

export const PROTOCOL_VERSION = 1;

// ─── Browser state ──────────────────────────────────────────────────────────────────────────

export type TabInfo = { id: string; url: string; title: string; active: boolean };

export type BrowserState = {
	tabs: TabInfo[];
	activeTabId: string | null;
	/** CSS pixel size of the page viewport the screencast shows */
	viewport: { width: number; height: number };
};

// ─── Agent actions ──────────────────────────────────────────────────────────────────────────

export type ScrollDirection = 'up' | 'down' | 'left' | 'right';

/** What the agent (through MCP tools) asks the browser to do. Refs come from the last snapshot. */
export type Action =
	| { kind: 'navigate'; url: string }
	| { kind: 'history'; direction: 'back' | 'forward' | 'reload' }
	| { kind: 'click'; ref: string; double?: boolean }
	| { kind: 'type'; ref: string; text: string; submit?: boolean; append?: boolean }
	| { kind: 'select'; ref: string; values: string[] }
	| { kind: 'press'; key: string }
	| { kind: 'scroll'; direction: ScrollDirection; pages?: number; ref?: string }
	| { kind: 'wait'; text?: string; seconds?: number }
	| { kind: 'tab'; action: 'new' | 'select' | 'close'; tabId?: string; url?: string };

/** A page as the agent sees it: an accessibility snapshot with element refs (`[ref=e12]`) */
export type PageSnapshot = {
	tabId: string;
	url: string;
	title: string;
	snapshot: string;
	/** The snapshot was cut to the size limit */
	truncated: boolean;
	tabs: TabInfo[];
};

/** What the human is asked to review before a sensitive action runs */
export type ActionReview = {
	/** One line, e.g. `Click "Pay €48.90" on www.trenitalia.com` */
	summary: string;
	/** Why the guard stopped it (rules that matched), user-facing */
	reasons: string[];
	url: string;
	host: string;
	element: { role: string; name: string; tag: string } | null;
	/** JPEG (base64) of the viewport, when it could be taken */
	screenshot: string | null;
	/** Where the target is on that screenshot (CSS px), so the UI can outline it */
	box: {
		x: number;
		y: number;
		width: number;
		height: number;
		viewportWidth: number;
		viewportHeight: number;
	} | null;
};

export type ActResult =
	| { status: 'done'; page: PageSnapshot | null; note?: string }
	/** Parked in the daemon until the human approves (`confirm`) or rejects (`discard`) it */
	| { status: 'needs_approval'; pendingId: string; review: ActionReview }
	/** Never allowed to the agent (passwords, card numbers): the human must do it (handoff) */
	| { status: 'blocked'; reason: string };

export type ReadResult = {
	tabId: string;
	url: string;
	title: string;
	text: string;
	truncated: boolean;
};

export type ScreenshotResult = { mime: 'image/jpeg'; data: string; width: number; height: number };

/** RPC methods the daemon serves, with their params and results */
export type Methods = {
	state: { params: Record<string, never>; result: BrowserState };
	act: { params: { tabId?: string; action: Action }; result: ActResult };
	snapshot: { params: { tabId?: string }; result: PageSnapshot };
	read: { params: { tabId?: string }; result: ReadResult };
	screenshot: { params: { tabId?: string; fullPage?: boolean }; result: ScreenshotResult };
	/** Runs a parked action: only the relay calls it, after the human approved */
	confirm: { params: { pendingId: string }; result: ActResult };
	discard: { params: { pendingId: string }; result: { discarded: boolean } };
	/** Starts / stops the screencast of the active tab (the relay asks while viewers are connected) */
	'view.start': {
		params: { maxWidth: number; maxHeight: number; quality: number };
		result: { ok: true };
	};
	'view.stop': { params: Record<string, never>; result: { ok: true } };
};

export type MethodName = keyof Methods;

export const ERROR_CODES = [
	'NO_TAB',
	'STALE_REF',
	'TIMEOUT',
	'NAVIGATION',
	'BLOCKED_HOST',
	'BAD_INPUT',
	'UNKNOWN_PENDING',
	'BROWSER',
	'OFFLINE',
	'BUSY'
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export type RpcError = { code: ErrorCode; message: string };

// ─── Human input (live view → relay → daemon) ───────────────────────────────────────────────

/** Bit flags, same as CDP `Input.dispatch*Event.modifiers` */
export const MODIFIERS = { alt: 1, ctrl: 2, meta: 4, shift: 8 } as const;

export type MouseButton = 'none' | 'left' | 'middle' | 'right';

/**
 * Coordinates are normalised to the frame (0..1 on both axes), so the viewer never needs to
 * know the page's CSS size and any canvas scaling works.
 */
export type HumanInput =
	| {
			type: 'mouse';
			event: 'down' | 'up' | 'move';
			x: number;
			y: number;
			button: MouseButton;
			clickCount: number;
			modifiers: number;
	  }
	| { type: 'wheel'; x: number; y: number; deltaX: number; deltaY: number; modifiers: number }
	| {
			type: 'key';
			event: 'down' | 'up';
			key: string;
			code: string;
			keyCode: number;
			modifiers: number;
	  }
	/** Paste, IME and mobile keyboards: inserted as text */
	| { type: 'text'; text: string }
	| { type: 'nav'; action: 'back' | 'forward' | 'reload' }
	| { type: 'go'; url: string }
	| { type: 'tab'; action: 'select' | 'new' | 'close'; tabId?: string }
	/**
	 * Fit the page viewport to the viewer's screen (CSS px), e.g. portrait on a phone; without a
	 * size, back to the browser window. Lasts while someone watches.
	 */
	| { type: 'viewport'; width?: number; height?: number }
	/**
	 * Page zoom on the machine's browser, like Chrome's Ctrl +/−: the page lays out for a
	 * smaller (or larger) viewport, drawn bigger. 1 is normal. Lasts while someone watches.
	 */
	| { type: 'zoom'; level: number };

/** Bounds of a fitted viewport (CSS px) */
export const VIEWPORT_LIMITS = { min: 320, max: 1920 } as const;

/** Page zoom steps (Chrome's own) */
export const ZOOM_LEVELS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2] as const;

// ─── Wire messages ──────────────────────────────────────────────────────────────────────────

export type RelayMessage =
	| { t: 'call'; id: number; method: MethodName; params: unknown }
	| { t: 'input'; input: HumanInput }
	| { t: 'ping' };

/**
 * A text field visible in the live view, normalised to the frame (0..1). Touch viewers open
 * the device keyboard when a tap lands on one: mobile browsers only show it during the tap.
 */
export type FieldBox = { x: number; y: number; width: number; height: number };

export type DaemonMessage =
	| { t: 'hello'; version: number; browser: string; state: BrowserState }
	| { t: 'fields'; tabId: string; fields: FieldBox[] }
	| { t: 'result'; id: number; ok: true; result: unknown }
	| { t: 'result'; id: number; ok: false; error: RpcError }
	| { t: 'state'; state: BrowserState }
	| { t: 'pong' };

// ─── Screencast frames (binary) ─────────────────────────────────────────────────────────────

export type FrameHeader = {
	tabId: string;
	seq: number;
	/** CSS pixel size of the viewport the frame shows (input coordinates map onto it) */
	width: number;
	height: number;
};

/** `[u32 header length][header JSON][JPEG bytes]` */
export function encodeFrame(header: FrameHeader, jpeg: Uint8Array): Uint8Array {
	const head = new TextEncoder().encode(JSON.stringify(header));
	const out = new Uint8Array(4 + head.length + jpeg.length);
	new DataView(out.buffer).setUint32(0, head.length);
	out.set(head, 4);
	out.set(jpeg, 4 + head.length);
	return out;
}

export function decodeFrame(data: Uint8Array): { header: FrameHeader; jpeg: Uint8Array } {
	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	const length = view.getUint32(0);
	if (length > 4096 || 4 + length > data.byteLength) throw new Error('Malformed frame');
	const header = JSON.parse(new TextDecoder().decode(data.subarray(4, 4 + length))) as FrameHeader;
	return { header, jpeg: data.subarray(4 + length) };
}

// ─── Limits shared by both sides ────────────────────────────────────────────────────────────

/** Snapshots and page text sent to the model are cut to this many characters */
export const MAX_SNAPSHOT_CHARS = 40_000;
export const MAX_READ_CHARS = 40_000;
/** One RPC never runs longer than this (navigation included) */
export const RPC_TIMEOUT_MS = 60_000;
