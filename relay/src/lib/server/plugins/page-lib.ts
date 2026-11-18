/**
 * What a script sees: a Playwright-style `page` (and `input`), with the types of the subset it
 * supports. Both are sent to the script runner with every job:
 * - `DECLARATIONS` become the global types the runner's type checker knows (`Page`, `Locator`,
 *   `Response`) plus the single namespace `browser`, which the runner turns into the RPC
 *   `browser.op(…)`;
 * - `PAGE_LIB` is prepended to the script as its first line. It builds locator chains locally and
 *   sends one `browser.op` per Playwright call; the daemon rebuilds and runs it, through the
 *   guard and the redaction. Line 1 is the library, so script lines are shifted by one
 *   (`fixLines` maps diagnostics back).
 *
 * Nothing here is a security boundary: a script calling `browser.op` directly gets the same
 * checks in the daemon.
 */

export const DECLARATIONS = String.raw`
/** One Playwright call, run by the daemon. Scripts use page instead. */
declare namespace browser {
	function op(op: { [key: string]: unknown }): Promise<{ value: unknown; url: string }>;
}

type AriaRole = 'alert' | 'alertdialog' | 'application' | 'article' | 'banner' | 'blockquote' | 'button' | 'caption' | 'cell' | 'checkbox' | 'code' | 'columnheader' | 'combobox' | 'complementary' | 'contentinfo' | 'definition' | 'deletion' | 'dialog' | 'directory' | 'document' | 'emphasis' | 'feed' | 'figure' | 'form' | 'generic' | 'grid' | 'gridcell' | 'group' | 'heading' | 'img' | 'insertion' | 'link' | 'list' | 'listbox' | 'listitem' | 'log' | 'main' | 'marquee' | 'math' | 'meter' | 'menu' | 'menubar' | 'menuitem' | 'menuitemcheckbox' | 'menuitemradio' | 'navigation' | 'none' | 'note' | 'option' | 'paragraph' | 'presentation' | 'progressbar' | 'radio' | 'radiogroup' | 'region' | 'row' | 'rowgroup' | 'rowheader' | 'scrollbar' | 'search' | 'searchbox' | 'separator' | 'slider' | 'spinbutton' | 'status' | 'strong' | 'subscript' | 'superscript' | 'switch' | 'tab' | 'table' | 'tablist' | 'tabpanel' | 'term' | 'textbox' | 'time' | 'timer' | 'toolbar' | 'tooltip' | 'tree' | 'treegrid' | 'treeitem';

interface RoleOptions {
	name?: string;
	exact?: boolean;
	checked?: boolean;
	disabled?: boolean;
	expanded?: boolean;
	includeHidden?: boolean;
	level?: number;
	pressed?: boolean;
	selected?: boolean;
}

/** Text arguments are strings (no RegExp): exact: true for a whole, case-sensitive match */
interface Locators {
	locator(selector: string, options?: { hasText?: string; hasNotText?: string }): Locator;
	getByRole(role: AriaRole, options?: RoleOptions): Locator;
	getByText(text: string, options?: { exact?: boolean }): Locator;
	getByLabel(text: string, options?: { exact?: boolean }): Locator;
	getByPlaceholder(text: string, options?: { exact?: boolean }): Locator;
	getByAltText(text: string, options?: { exact?: boolean }): Locator;
	getByTitle(text: string, options?: { exact?: boolean }): Locator;
	getByTestId(testId: string): Locator;
}

/**
 * A Playwright locator (subset). Actions are strict (one element) and go through the owner's
 * guard: one that pays, buys, books, sends or deletes pauses the script until the owner approves.
 * Reads have secrets the owner typed redacted.
 */
interface Locator extends Locators {
	first(): Locator;
	last(): Locator;
	nth(index: number): Locator;
	filter(options: { hasText?: string; hasNotText?: string; visible?: boolean }): Locator;
	/** One locator per match (count() then nth(i)) */
	all(): Promise<Locator[]>;
	click(options?: { timeout?: number }): Promise<void>;
	dblclick(options?: { timeout?: number }): Promise<void>;
	/** Replaces the field's content (typed key by key) */
	fill(value: string): Promise<void>;
	/** Types at the end of the field's content */
	pressSequentially(text: string): Promise<void>;
	press(key: string): Promise<void>;
	selectOption(values: string | string[]): Promise<string[]>;
	check(): Promise<void>;
	uncheck(): Promise<void>;
	setChecked(checked: boolean): Promise<void>;
	hover(): Promise<void>;
	scrollIntoViewIfNeeded(): Promise<void>;
	waitFor(options?: { state?: 'attached' | 'detached' | 'visible' | 'hidden'; timeout?: number }): Promise<void>;
	count(): Promise<number>;
	innerText(): Promise<string>;
	textContent(): Promise<string | null>;
	allInnerTexts(): Promise<string[]>;
	allTextContents(): Promise<string[]>;
	getAttribute(name: string): Promise<string | null>;
	isVisible(): Promise<boolean>;
	isChecked(): Promise<boolean>;
	isEnabled(): Promise<boolean>;
	/** YAML accessibility tree of the element: a compact way to read a whole card */
	ariaSnapshot(): Promise<string>;
	/**
	 * Homebrowser: sets files on this <input type="file"> (often hidden: locate the input, not
	 * the button). Takes **https URLs, not paths**: the daemon downloads them from the public web
	 * (images and videos only, at most 20 files of 512 MB, 1 GB per run) into a folder deleted
	 * when the run ends. Waits for the downloads, then sets them like Playwright.
	 */
	setInputFiles(urls: string | string[]): Promise<void>;
}

/**
 * A fetch/XHR response the page received from one of the script's hosts. Only url, status and
 * the JSON body: no headers, no cookies. Sign-in and token endpoints are never recorded.
 */
interface Response {
	url(): string;
	status(): number;
	ok(): boolean;
	request(): { method(): string; url(): string };
	/** The parsed JSON body (only JSON responses are readable) */
	json(): Promise<any>;
	text(): Promise<string>;
}

/**
 * The script's own browser tab (Playwright Page, subset). It starts blank: call goto first.
 * Not available: evaluate, $eval, content, route, request, cookies, frames, screenshots.
 */
interface Page extends Locators {
	goto(url: string, options?: { waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' | 'commit'; timeout?: number }): Promise<null>;
	goBack(): Promise<null>;
	goForward(): Promise<null>;
	reload(): Promise<null>;
	url(): string;
	title(): Promise<string>;
	waitForTimeout(ms: number): Promise<void>;
	waitForLoadState(state?: 'load' | 'domcontentloaded' | 'networkidle', options?: { timeout?: number }): Promise<void>;
	waitForSelector(selector: string, options?: { state?: 'attached' | 'detached' | 'visible' | 'hidden'; timeout?: number }): Promise<void>;
	/**
	 * The next response matching a URL glob ('**' any characters, '*' any but '/'), a RegExp or a
	 * predicate. Responses are recorded from the start of the run, so calling it after the
	 * navigation or scroll that triggers the request still finds it; each response is returned
	 * once. Paginate by scrolling (page.mouse.wheel) and waiting for the next one.
	 */
	waitForResponse(urlOrPredicate: string | RegExp | ((response: Response) => boolean), options?: { timeout?: number }): Promise<Response>;
	/**
	 * Homebrowser addition (not in Playwright): every response recorded so far in this run (fetch
	 * and XHR of the script's hosts), oldest first. Use it to discover the API a page calls.
	 */
	responses(): Promise<Array<{ url: string; method: string; status: number }>>;
	keyboard: { press(key: string): Promise<void> };
	mouse: { wheel(deltaX: number, deltaY: number): Promise<void> };
}
`;

/**
 * The library, written as plain lines for reading; `PAGE_LIB` joins them into the single first
 * line of the script. No line comments and every statement ends with a semicolon, so joining is
 * safe.
 */
const SOURCE = String.raw`
const page = ((): Page => {
	let currentUrl = 'about:blank';
	const call = async (op: { [key: string]: unknown }): Promise<unknown> => {
		const reply = await browser.op(op);
		currentUrl = reply.url;
		return reply.value;
	};
	const str = (value: unknown, method: string): string => {
		if (typeof value !== 'string') throw new TypeError(method + ': only string arguments are supported (no RegExp).');
		return value;
	};
	const withOptions = (step: unknown[], options: unknown): unknown[] => options === undefined ? step : [...step, options];
	const make = (chain: unknown[][]): Locator => {
		const next = (step: unknown[]): Locator => make([...chain, step]);
		const act = async (op: { [key: string]: unknown }): Promise<unknown> => call({ ...op, locator: chain });
		const read = async (what: string, name?: string): Promise<unknown> => act({ op: 'read', read: what, name });
		const self: Locator = {
			locator: (selector, options) => options === undefined ? next(['locator', str(selector, 'locator')]) : make([...chain, ['locator', str(selector, 'locator')], ['filter', options]]),
			getByRole: (role, options) => next(withOptions(['getByRole', role], options)),
			getByText: (text, options) => next(withOptions(['getByText', str(text, 'getByText')], options)),
			getByLabel: (text, options) => next(withOptions(['getByLabel', str(text, 'getByLabel')], options)),
			getByPlaceholder: (text, options) => next(withOptions(['getByPlaceholder', str(text, 'getByPlaceholder')], options)),
			getByAltText: (text, options) => next(withOptions(['getByAltText', str(text, 'getByAltText')], options)),
			getByTitle: (text, options) => next(withOptions(['getByTitle', str(text, 'getByTitle')], options)),
			getByTestId: (testId) => next(['getByTestId', str(testId, 'getByTestId')]),
			first: () => next(['first']),
			last: () => next(['last']),
			nth: (index) => next(['nth', index]),
			filter: (options) => next(['filter', options]),
			all: async () => {
				const count = await self.count();
				const list: Locator[] = [];
				for (let index = 0; index < count; index++) list.push(self.nth(index));
				return list;
			},
			click: async () => { await act({ op: 'click' }); },
			dblclick: async () => { await act({ op: 'click', double: true }); },
			fill: async (value) => { await act({ op: 'fill', text: str(value, 'fill') }); },
			pressSequentially: async (text) => { await act({ op: 'type', text: str(text, 'pressSequentially') }); },
			press: async (key) => { await act({ op: 'press', key }); },
			selectOption: async (values) => {
				const list = Array.isArray(values) ? values : [values];
				await act({ op: 'select', values: list });
				return list;
			},
			check: async () => { if (!(await self.isChecked())) await self.click(); },
			uncheck: async () => { if (await self.isChecked()) await self.click(); },
			setChecked: async (checked) => { if (checked) await self.check(); else await self.uncheck(); },
			hover: async () => { await act({ op: 'hover' }); },
			scrollIntoViewIfNeeded: async () => { await act({ op: 'scrollIntoView' }); },
			waitFor: async (options) => { await act({ op: 'waitFor', state: options?.state, timeout: options?.timeout }); },
			count: async () => Number(await read('count')),
			innerText: async () => String(await read('innerText')),
			textContent: async () => {
				const value = await read('textContent');
				return typeof value === 'string' ? value : null;
			},
			allInnerTexts: async () => {
				const value = await read('allInnerTexts');
				return Array.isArray(value) ? value.map(String) : [];
			},
			allTextContents: async () => {
				const value = await read('allTextContents');
				return Array.isArray(value) ? value.map(String) : [];
			},
			getAttribute: async (name) => {
				const value = await read('getAttribute', name);
				return typeof value === 'string' ? value : null;
			},
			isVisible: async () => (await read('isVisible')) === true,
			isChecked: async () => (await read('isChecked')) === true,
			isEnabled: async () => (await read('isEnabled')) === true,
			ariaSnapshot: async () => String(await read('ariaSnapshot')),
			setInputFiles: async (urls) => {
				const list = Array.isArray(urls) ? urls : [urls];
				for (let round = 0; round < 60; round++) {
					const value = await act({ op: 'setInputFiles', urls: list });
					if (!(value && typeof value === 'object' && (value as { pending?: unknown }).pending === true)) return;
				}
				throw new Error('setInputFiles: the downloads did not finish in time.');
			}
		};
		return self;
	};
	type Recorded = { id: number; url: string; status: number; method: string };
	const seen: Recorded[] = [];
	const used = new Set<number>();
	let lastId = 0;
	const fetchNew = async (wait: number): Promise<void> => {
		const list = await call({ op: 'responses', after: lastId, wait });
		if (!Array.isArray(list)) return;
		for (const entry of list as Recorded[]) {
			seen.push(entry);
			if (entry.id > lastId) lastId = entry.id;
		}
	};
	const toResponse = (entry: Recorded): Response => {
		let body: Promise<unknown> | null = null;
		const response: Response = {
			url: () => entry.url,
			status: () => entry.status,
			ok: () => entry.status >= 200 && entry.status < 300,
			request: () => ({ method: () => entry.method, url: () => entry.url }),
			json: async () => {
				body ??= call({ op: 'responseBody', id: entry.id });
				return body;
			},
			text: async () => JSON.stringify(await response.json())
		};
		return response;
	};
	const globToRegExp = (glob: string): RegExp => {
		let source = '^';
		let inBraces = false;
		for (let index = 0; index < glob.length; index++) {
			const char = glob[index];
			if (char === '*') {
				if (glob[index + 1] === '*') { source += '.*'; index++; } else source += '[^/]*';
			} else if (char === '{') { inBraces = true; source += '(?:'; }
			else if (char === '}' && inBraces) { inBraces = false; source += ')'; }
			else if (char === ',' && inBraces) source += '|';
			else if ('\\^$+.()|[]?{}/'.includes(char)) source += '\\' + char;
			else source += char;
		}
		return new RegExp(source + '$');
	};
	const matcher = (pattern: string | RegExp | ((response: Response) => boolean)): ((response: Response) => boolean) => {
		if (typeof pattern === 'function') return pattern;
		const regexp = typeof pattern === 'string' ? globToRegExp(pattern) : pattern;
		return (response) => { regexp.lastIndex = 0; return regexp.test(response.url()); };
	};
	const root = make([]);
	return {
		locator: root.locator,
		getByRole: root.getByRole,
		getByText: root.getByText,
		getByLabel: root.getByLabel,
		getByPlaceholder: root.getByPlaceholder,
		getByAltText: root.getByAltText,
		getByTitle: root.getByTitle,
		getByTestId: root.getByTestId,
		goto: async (url) => { await call({ op: 'goto', url: str(url, 'goto') }); return null; },
		goBack: async () => { await call({ op: 'history', direction: 'back' }); return null; },
		goForward: async () => { await call({ op: 'history', direction: 'forward' }); return null; },
		reload: async () => { await call({ op: 'history', direction: 'reload' }); return null; },
		url: () => currentUrl,
		title: async () => String(await call({ op: 'title' })),
		waitForTimeout: async (ms) => { await call({ op: 'wait', ms }); },
		waitForLoadState: async (state, options) => { await call({ op: 'loadState', state: state ?? 'load', timeout: options?.timeout }); },
		waitForSelector: async (selector, options) => { await root.locator(selector).first().waitFor(options); },
		waitForResponse: async (pattern, options) => {
			const test = matcher(pattern);
			const timeout = options?.timeout ?? 30000;
			const polls = Math.max(1, Math.ceil(timeout / 1000));
			for (let poll = 0; poll <= polls; poll++) {
				for (const entry of seen) {
					if (used.has(entry.id)) continue;
					const response = toResponse(entry);
					if (test(response)) { used.add(entry.id); return response; }
				}
				if (poll < polls) await fetchNew(poll === 0 ? 0 : 1000);
			}
			throw new Error('page.waitForResponse: Timeout ' + timeout + 'ms exceeded.');
		},
		responses: async () => {
			let before = -1;
			while (lastId !== before) { before = lastId; await fetchNew(0); }
			return seen.map((entry) => ({ url: entry.url, method: entry.method, status: entry.status }));
		},
		keyboard: { press: async (key) => { await call({ op: 'press', key }); } },
		mouse: { wheel: async (deltaX, deltaY) => { await call({ op: 'wheel', dx: deltaX, dy: deltaY }); } }
	};
})();
`;

/** The library as one line (see `SOURCE`) */
export const PAGE_LIB = SOURCE.trim()
	.split('\n')
	.map((line) => line.trim())
	.join(' ');

/** Lines the library adds before the script */
export const LIB_LINES = 1;

/**
 * Scripts come in two forms:
 * - a body (what agents write with `script_run`): top-level `await`, `page` and `input` in scope,
 *   `return` the result;
 * - a module (community plugins, `plugins/<name>/script.ts`, typed in the editor):
 *   `export default async function run(page: Page, input: Input) { … }`. Types and helpers may
 *   sit around it; `import type` lines are dropped (`plugins/sdk.d.ts` is global), nothing else
 *   is imported or exported.
 * Both run the same way: a module's function is called with the run's `page` and `input`, and
 * its parameter types are checked against the plugin's input schema.
 */
const MODULE_HEAD = /^export default async function\s*([A-Za-z_$][\w$]*)?\s*\(/m;

export const isModuleScript = (code: string) => MODULE_HEAD.test(code);

/** What keeps a script from running in either form (beyond type errors, which the runner reports) */
export function scriptProblems(code: string): string[] {
	const problems: string[] = [];
	const module = isModuleScript(code);
	const heads = code.match(new RegExp(MODULE_HEAD.source, 'gm'))?.length ?? 0;
	if (heads > 1) problems.push('code: only one "export default async function".');
	code.split('\n').forEach((line, index) => {
		if (/^\s*import\s+type\b/.test(line) && module) return;
		if (MODULE_HEAD.test(line)) return;
		if (/^\s*(import|export)\b/.test(line)) {
			problems.push(
				`code line ${index + 1}: no imports or exports (scripts run in a sandbox; a module script has only "export default async function run(page, input) { … }").`
			);
		}
	});
	return problems;
}

/**
 * The script the runner gets: the library and `input` on line 1, the author's code from line 2
 * (a module keeps its line numbers: its type imports become empty lines), then `return null`
 * for scripts that return nothing.
 * `inputType` is a TypeScript type for `input` (from the plugin's schema); without one, the type
 * is inferred from the value.
 */
export function assembleScript(code: string, input: unknown, inputType?: string): string {
	const annotation = inputType ? `: ${inputType}` : '';
	const head = `${PAGE_LIB} const input${annotation} = ${JSON.stringify(input ?? {})};`;
	if (!isModuleScript(code)) return `${head}\n${code}\nreturn null;`;
	const body = code
		.split('\n')
		.map((line) => (/^\s*import\s+type\b/.test(line) ? '' : line))
		.join('\n')
		.replace(MODULE_HEAD, 'async function __plugin(');
	// The assignment checks the function's parameters against the real input type
	return `${head}\n${body}\nconst __run: (page_: Page, input_: typeof input) => Promise<unknown> = __plugin;\nreturn await __run(page, input);`;
}

/**
 * Diagnostics and stacks name `script.ts:<line>:<col>` and `line <n>` of the assembled script:
 * shifted back to the author's lines. Line 1 (the library) is reported as such. The runner's
 * hints are about its other host application and are dropped.
 */
export function fixLines(text: string): string {
	const shift = (line: string) => Number(line) - LIB_LINES;
	return text
		.split('\n')
		.filter((line) => !/^\s*hint: /.test(line))
		.join('\n')
		.replace(/script\.ts:(\d+):(\d+)/g, (_, line: string, column: string) =>
			shift(line) < 1 ? 'page library' : `script.ts:${shift(line)}:${column}`
		)
		.replace(/\bline (\d+)\b/g, (_, line: string) =>
			shift(line) < 1 ? 'the page library' : `line ${shift(line)}`
		);
}
