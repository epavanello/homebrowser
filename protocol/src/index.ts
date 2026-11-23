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

export type TabInfo = {
	id: string;
	url: string;
	title: string;
	active: boolean;
	/** The tab is loading a document, like Chrome's tab spinner (older daemons send none) */
	loading?: boolean;
	/** The tab's session history has an entry behind / ahead (older daemons send none) */
	canGoBack?: boolean;
	canGoForward?: boolean;
};

export type BrowserState = {
	tabs: TabInfo[];
	activeTabId: string | null;
	/** CSS pixel size of the page viewport the screencast shows */
	viewport: { width: number; height: number };
};

// ─── Agent actions ──────────────────────────────────────────────────────────────────────────

export type ScrollDirection = 'up' | 'down' | 'left' | 'right';

/**
 * One step of a Playwright locator built by a script (plugin), rebuilt in the daemon from the
 * page. Only these methods exist: a script reaches what the agent reaches, nothing more.
 */
export type LocatorStep =
	| ['locator', string]
	| ['getByRole', string, RoleOptions?]
	| [
			'getByText' | 'getByLabel' | 'getByPlaceholder' | 'getByAltText' | 'getByTitle',
			string,
			{ exact?: boolean }?
	  ]
	| ['getByTestId', string]
	| ['first']
	| ['last']
	| ['nth', number]
	| ['filter', { hasText?: string; hasNotText?: string; visible?: boolean }];

export type RoleOptions = {
	name?: string;
	exact?: boolean;
	checked?: boolean;
	disabled?: boolean;
	expanded?: boolean;
	includeHidden?: boolean;
	level?: number;
	pressed?: boolean;
	selected?: boolean;
};

export type LocatorChain = LocatorStep[];

/** The element an action targets: a ref from the page view, or a script's locator */
export type Target = { ref: string; locator?: never } | { locator: LocatorChain; ref?: never };

/** What the agent (through MCP tools) asks the browser to do. Refs come from the page view. */
export type Action =
	| { kind: 'navigate'; url: string }
	| { kind: 'history'; direction: 'back' | 'forward' | 'reload' }
	| ({ kind: 'click'; double?: boolean } & Target)
	| ({ kind: 'type'; text: string; submit?: boolean; append?: boolean } & Target)
	| ({ kind: 'select'; values: string[] } & Target)
	/** On the focused element, or on `locator` (scripts) */
	| { kind: 'press'; key: string; locator?: LocatorChain }
	| { kind: 'scroll'; direction: ScrollDirection; pages?: number; ref?: string }
	| { kind: 'wait'; text?: string; seconds?: number }
	| { kind: 'tab'; action: 'new' | 'select' | 'close'; tabId?: string; url?: string };

/**
 * A page as the agent sees it: a view of what is actually rendered on screen, as short
 * pseudo-markdown (`# heading`, `- item`, `| cell |`), with refs on interactive elements:
 * `[Link text → host/path e12]`, `[button "Search" e5]`, `[textbox "From" = "Milano" e7]`
 * (`f1e3` inside the first iframe). The view covers a few screens from the reading position;
 * `more` says what is left below (`read` with the next `page`, or `find`).
 */
export type PageView = {
	tabId: string;
	url: string;
	title: string;
	view: string;
	/** Which chunk of the page this is, from the reading position (1 = the current screen); 0: a `find` result */
	page: number;
	/**
	 * What is left below this chunk; null when it reaches the end of the page. `chars` 0: nothing
	 * yet, but the page loads more when scrolled (a feed)
	 */
	more: { screens: number; chars: number } | null;
	/** Content above the reading position (the page was scrolled), on the first chunk only */
	above: { screens: number; chars: number } | null;
	/** For `find`: the query and how many lines matched (`shown` fit in the size limit) */
	find?: { query: string; matches: number; shown: number };
	/** Tabs the daemon closed before this result: idle too long, or over the open-tab limit */
	closedTabs: string[];
	tabs: TabInfo[];
};

/** What `read` returns next: a chunk (`page`, default the one after the last), or a search */
export type ReadParams = { tabId?: string; page?: number; find?: string };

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
	| { status: 'done'; page: PageView | null; note?: string }
	/** Parked in the daemon until the human approves (`confirm`) or rejects (`discard`) it */
	| { status: 'needs_approval'; pendingId: string; review: ActionReview }
	/** Never allowed to the agent (passwords, card numbers): the human must do it (handoff) */
	| { status: 'blocked'; reason: string };

export type ScreenshotResult = {
	mime: 'image/jpeg';
	data: string;
	width: number;
	height: number;
	/** With `marks`: how many refs of the latest view were labelled on the image */
	marks?: number;
};

// ─── Inspecting an element (plugin authoring) ───────────────────────────────────────────────

/** A Playwright locator suggested for an element, checked on the page as it is now */
export type InspectLocator = {
	/** Script code, e.g. `page.getByRole('button', { name: 'Search', exact: true })` */
	code: string;
	/** How many elements it matches now (1: unique) */
	count: number;
	/** Which match is the element, from 0: `.nth(index)` when it is not unique */
	index: number;
};

/** One element of the page view, read-only, for writing plugins and scripts (`inspect`) */
export type ElementInspect = {
	ref: string;
	tag: string;
	/** Explicit or implicit ARIA role ('' when none) */
	role: string;
	/** Accessible name, roughly as getByRole sees it */
	name: string;
	/** id, test ids, name, type, href, aria-*, … (secrets redacted, long values cut) */
	attributes: Record<string, string>;
	/** Classes that look stable (hashed and utility-looking ones left out) */
	classes: string[];
	/** CSS px on its frame's viewport; null when it has no box */
	box: { x: number; y: number; width: number; height: number } | null;
	visible: boolean;
	/** What is drawn over its centre, when that is something else */
	coveredBy: string | null;
	/** Host of the iframe it is in; null in the page itself (scripts cannot reach into frames) */
	frame: string | null;
	/** Most preferred first: test id, role and name, label, placeholder, text, CSS */
	locators: InspectLocator[];
	/** The repeated item it is inside (a card in a list), to loop over in a plugin */
	item: (InspectLocator & { tag: string }) | null;
};

// ─── Agent view (the owner's debug panel on the live page) ──────────────────────────────────

/**
 * A box normalised to the main frame's viewport (0..1 on both axes), like live-view input: the
 * viewer draws it over the letterboxed frame without knowing the page's CSS size.
 */
export type ViewBox = { x: number; y: number; width: number; height: number };

/**
 * What the owner does through the agent view: the agent's own element actions, by ref. They run
 * through `Agent.act` (ref resolution, guard, settle) exactly like the agent's.
 */
export type DebugAction =
	| { kind: 'click'; ref: string }
	| { kind: 'type'; ref: string; text: string; submit?: boolean }
	| { kind: 'select'; ref: string; values: string[] };

/** The element under a point of the frame: the nearest one with a ref, or null (not in the view) */
export type DebugInspect = {
	ref: string | null;
	/** Tag of the element hit (lowercase), null when nothing is there */
	tag: string | null;
	/** The ref's element, or what was hit when no ancestor has a ref */
	box: ViewBox | null;
};

/** The last page view the daemon returned to the agent for a tab (memory only) */
export type DebugLast = { page: PageView | null; at: number | null };

// ─── Scripts (plugins) ──────────────────────────────────────────────────────────────────────

/**
 * What a script's `page` asks of the daemon, one Playwright call at a time. The script runs in a
 * sandbox next to the relay; the daemon runs these in a tab of its own, through the same guard
 * and redaction as the agent's tools. There is no evaluate, no request, no cookies, no headers.
 */
export type ScriptOp =
	| { op: 'goto'; url: string }
	| { op: 'history'; direction: 'back' | 'forward' | 'reload' }
	| { op: 'url' }
	| { op: 'title' }
	| { op: 'wait'; ms: number }
	| { op: 'loadState'; state: 'load' | 'domcontentloaded' | 'networkidle'; timeout?: number }
	| { op: 'wheel'; dx: number; dy: number }
	| { op: 'press'; key: string; locator?: LocatorChain }
	| { op: 'click'; locator: LocatorChain; double?: boolean }
	| { op: 'fill'; locator: LocatorChain; text: string }
	| { op: 'type'; locator: LocatorChain; text: string }
	| { op: 'select'; locator: LocatorChain; values: string[] }
	| { op: 'hover'; locator: LocatorChain }
	| { op: 'scrollIntoView'; locator: LocatorChain }
	| {
			op: 'waitFor';
			locator: LocatorChain;
			state?: 'attached' | 'detached' | 'visible' | 'hidden';
			timeout?: number;
	  }
	| { op: 'read'; locator: LocatorChain; read: LocatorRead; name?: string }
	/** JSON responses of the script's hosts recorded in its tab after `after`; waits up to `wait` ms */
	| { op: 'responses'; after: number; wait?: number }
	/** The parsed (and redacted) JSON body of a recorded response */
	| { op: 'responseBody'; id: number }
	/**
	 * Files for an `<input type=file>`, given as https URLs (never paths): the daemon downloads
	 * them (public hosts, images and videos, size-capped) into a folder of the run, deleted when
	 * the run ends. Answers `{ pending: true }` while downloads continue: call again.
	 */
	| { op: 'setInputFiles'; locator: LocatorChain; urls: string[] };

export const LOCATOR_READS = [
	'count',
	'innerText',
	'textContent',
	'allInnerTexts',
	'allTextContents',
	'isVisible',
	'isChecked',
	'isEnabled',
	'getAttribute',
	'ariaSnapshot'
] as const;
export type LocatorRead = (typeof LOCATOR_READS)[number];

/** A response recorded in a script's tab (fetch/XHR, its hosts, never auth endpoints) */
export type RecordedResponse = { id: number; url: string; status: number; method: string };

export type ScriptOpResult =
	/** `url`: the script tab's URL after the call (Playwright's `page.url()` is synchronous) */
	| { status: 'done'; value: unknown; url: string }
	/** Parked like an agent action: the relay asks the owner, then `confirm(pendingId)` */
	| { status: 'needs_approval'; pendingId: string; review: ActionReview }
	| { status: 'blocked'; reason: string };

/** RPC methods the daemon serves, with their params and results */
export type Methods = {
	state: { params: Record<string, never>; result: BrowserState };
	act: { params: { tabId?: string; action: Action }; result: ActResult };
	/** The view from the current scroll position (resets the reading position) */
	snapshot: { params: { tabId?: string }; result: PageView };
	/** The next chunk of the view (scrolling the real page there), a given one, or a search */
	read: { params: ReadParams; result: PageView };
	/** `marks`: the viewport with each ref of the latest view boxed and labelled (`e12`) */
	screenshot: {
		params: { tabId?: string; fullPage?: boolean; marks?: boolean };
		result: ScreenshotResult;
	};
	/** Runs a parked action: only the relay calls it, after the human approved */
	confirm: { params: { pendingId: string }; result: ActResult };
	discard: { params: { pendingId: string }; result: { discarded: boolean } };
	/** Starts / stops the screencast of the active tab (the relay asks while viewers are connected) */
	'view.start': {
		params: { maxWidth: number; maxHeight: number; quality: number };
		result: { ok: true };
	};
	'view.stop': { params: Record<string, never>; result: { ok: true } };
	/**
	 * One call of a script. `hosts` scopes the run: navigation and recorded responses stay on
	 * them. The first op of a run opens its tab; `script.end` closes it.
	 */
	'script.op': { params: { runId: string; hosts: string[]; op: ScriptOp }; result: ScriptOpResult };
	'script.end': { params: { runId: string }; result: { ok: true } };
	/**
	 * The agent view (feature `debug`). Reads keep a reading position of their own: they never
	 * move the agent's, never touch tabs and keep the agent's refs valid.
	 */
	'debug.view': { params: ReadParams; result: PageView };
	'debug.last': { params: { tabId?: string }; result: DebugLast };
	/** The owner's action through the agent view: the guard decides as for the agent */
	'debug.act': { params: { tabId?: string; action: DebugAction }; result: ActResult };
	/** Where a ref's element is on the frame; `reveal` scrolls it into view first */
	'debug.box': {
		params: { tabId?: string; ref: string; reveal?: boolean };
		result: { box: ViewBox | null };
	};
	/** The element at a point of the frame (0..1) */
	'debug.inspect': { params: { tabId?: string; x: number; y: number }; result: DebugInspect };
	/** One element of the page view by ref (feature `inspect`): attributes and checked locators */
	inspect: { params: { tabId?: string; ref: string }; result: ElementInspect };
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
	/** `stop`: stop loading, like Chrome's ✕ (only sent to daemons that report `loading`) */
	| { type: 'nav'; action: 'back' | 'forward' | 'reload' | 'stop' }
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

/**
 * What a daemon can do beyond the base protocol, announced in `hello` (older daemons send none):
 * `scripts` = `script.op` / `script.end` (plugins); `view` = page views (`PageView`, `read`
 * with `page` / `find`) instead of accessibility snapshots; `debug` = the agent view on the
 * live page (`debug.*`); `inspect` = `inspect` (an element's attributes and locators).
 */
export const DAEMON_FEATURES = ['scripts', 'view', 'debug', 'inspect'] as const;
export type DaemonFeature = (typeof DAEMON_FEATURES)[number];

/**
 * Which code a program runs: the git commit it was started or built from, so the owner can tell
 * whether a daemon is behind the relay. Nulls when it could not be found out.
 */
export type CodeVersion = {
	/** Full commit hash */
	commit: string | null;
	/** Commit date, ISO 8601 (`git log -1 --format=%cI`) */
	date: string | null;
	/** Tracked files differ from the commit (a local edit); null when unknown */
	dirty: boolean | null;
};

export type DaemonMessage =
	| {
			t: 'hello';
			version: number;
			browser: string;
			state: BrowserState;
			features?: DaemonFeature[];
			/** The daemon's code version (older daemons send none) */
			code?: CodeVersion;
	  }
	| { t: 'fields'; tabId: string; fields: FieldBox[] }
	/**
	 * The link under the live view's mouse pointer (null: none), for the status bubble a browser
	 * shows at the bottom left. Sent only while someone watches, when it changes.
	 */
	| { t: 'link'; tabId: string; url: string | null }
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

/** A page view covers this many screens from the reading position… */
export const VIEW_SCREENS = 4;
/** …and at most this many characters (a `find` result too) */
export const VIEW_MAX_CHARS = 8_000;
/** Tabs left alone this long are closed at the next request (never the active or last one) */
export const TAB_IDLE_MS = 30 * 60_000;
/** At most this many open tabs: opening one more closes the least recently used */
export const MAX_TABS = 8;
/** One RPC never runs longer than this (navigation included) */
export const RPC_TIMEOUT_MS = 60_000;
/** A script's run: at most this many hosts, and values of at most this many characters */
export const MAX_SCRIPT_HOSTS = 10;
export const MAX_SCRIPT_VALUE_CHARS = 1_000_000;
/** Files a script may set on file inputs (`setInputFiles`): per call, per file, per run */
export const MAX_UPLOAD_FILES = 20;
export const MAX_UPLOAD_FILE_BYTES = 512 * 1024 * 1024;
export const MAX_UPLOAD_RUN_BYTES = 1024 * 1024 * 1024;
/** Content types a downloaded file may have (`image/*` and `video/*` only, no SVG) */
export const UPLOAD_CONTENT_TYPES: Record<string, string> = {
	'image/jpeg': 'jpg',
	'image/png': 'png',
	'image/gif': 'gif',
	'image/webp': 'webp',
	'image/heic': 'heic',
	'image/heif': 'heif',
	'image/avif': 'avif',
	'video/mp4': 'mp4',
	'video/quicktime': 'mov',
	'video/webm': 'webm',
	'video/x-m4v': 'm4v'
};
