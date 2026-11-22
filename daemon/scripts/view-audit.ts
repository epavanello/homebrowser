/**
 * Audit of the agent's page view, for developers: opens each URL in a local Chromium, takes the
 * daemon's real page view (src/view.ts, src/views.ts) after the same settle as an agent navigation, and writes
 * an HTML report: the screenshot with each ref of the view boxed and labelled, the view beside
 * it, and automatic checks:
 *   (a) visible clickable elements with no ref (links, buttons, roles, onclick, jsaction,
 *       the outermost pointer cursor; on screen and not covered),
 *   (b) refs whose element is not visible,
 *   (c) lines and link names repeated in the whole view,
 *   (d) view sizes and chunks,
 * plus a read-only table about each ref (what `browser_inspect` says: tag, role, name, attributes,
 * box, what covers its centre, the preferred locator). Nothing is written into the pages.
 *
 *   node scripts/view-audit.ts [--out DIR] [--browser PATH] [--headed] URL… | urls.json
 *
 * urls.json: ["https://…", …] or [{ "name": "google", "url": "https://…" }, …]. The report goes
 * to --out (default: a new temporary directory), never into the repository. --browser (or
 * CHROME_PATH): the Chrome/Chromium to run, else patchright's own.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium, type Page } from 'patchright';
import { VIEW_MAX_CHARS } from 'protocol';
import type { ElementInspect } from 'protocol';
import { settle } from '../src/agent.ts';
import { inspectElement } from '../src/inspect.ts';
import type { ViewState } from '../src/view.ts';
import { chunkView, PageViews, refsIn, type Mark, type ViewLine } from '../src/views.ts';

const { values, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		out: { type: 'string' },
		browser: { type: 'string' },
		headed: { type: 'boolean', default: false },
		width: { type: 'string', default: '1280' },
		height: { type: 'string', default: '800' },
		locale: { type: 'string', default: 'en-US' }
	}
});

type Target = { name: string; url: string };
const targets: Target[] = [];
for (const arg of positionals) {
	if (arg.endsWith('.json')) {
		const list = JSON.parse(readFileSync(arg, 'utf8')) as (string | Target)[];
		for (const item of list) targets.push(typeof item === 'string' ? named(item) : item);
	} else targets.push(named(arg));
}
if (targets.length === 0) {
	console.error('Usage: node scripts/view-audit.ts [--out DIR] [--browser PATH] URL… | urls.json');
	process.exit(2);
}

const repo = resolve(import.meta.dirname, '..', '..');
const out = resolve(values.out ?? mkdtempSync(join(tmpdir(), 'view-audit-')));
if (!relative(repo, out).startsWith('..')) {
	console.error(`Refusing to write the report inside the repository (${out}).`);
	process.exit(2);
}
mkdirSync(out, { recursive: true });

function named(url: string): Target {
	const u = new URL(url);
	return { name: (u.host + u.pathname).replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, ''), url };
}

type Report = {
	target: Target;
	error?: string;
	title?: string;
	view?: string;
	shot?: string;
	marks?: number;
	sizes?: Record<string, number | string>;
	unreffed?: Unreffed[];
	hidden?: ElementInspect[];
	repeats?: { lines: [string, number][]; names: [string, number][] };
	inspect?: ElementInspect[];
};

const browser = await chromium.launch({
	executablePath: values.browser ?? process.env.CHROME_PATH,
	headless: !values.headed,
	args: ['--disable-blink-features=AutomationControlled']
});
const context = await browser.newContext({
	viewport: { width: Number(values.width), height: Number(values.height) },
	locale: values.locale
});
const reports: Report[] = [];
for (const target of targets) {
	const page = await context.newPage();
	const report: Report = { target };
	try {
		await page.goto(target.url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
		await settle(page, { loaded: true });
		report.title = await page.title();
		Object.assign(report, await audit(page));
	} catch (cause) {
		report.error = (cause as Error).message.split('\n')[0];
	}
	reports.push(report);
	writeFileSync(join(out, `${target.name}.view.txt`), report.view ?? '');
	console.log(
		`${target.name}: ${report.error ?? `${report.view?.length} chars, ${report.marks} marks, ${report.unreffed?.length} clickable without ref, ${report.hidden?.length} hidden refs`}`
	);
	await page.close();
}
await browser.close();
writeFileSync(join(out, 'index.html'), html(reports));
console.log(`Report: ${join(out, 'index.html')}`);

async function audit(page: Page): Promise<Partial<Report>> {
	const views = new PageViews();
	const started = Date.now();
	const first = await views.current(page);
	const ms = Date.now() - started;
	const capture = await views.capture(page);
	const refs = refsIn(first.view);
	const shot = await views.markedScreenshot(page, refs, () =>
		page.screenshot({ type: 'jpeg', quality: 70 })
	);
	const inspect: ElementInspect[] = [];
	for (const ref of refs) {
		const element = await views.resolve(page, ref).catch(() => null);
		if (element) inspect.push(await inspectElement(page, element, ref).catch(() => null as never));
		void element?.dispose().catch(() => {});
	}
	return {
		view: first.view,
		shot: shot.data.toString('base64'),
		marks: shot.marks,
		sizes: {
			'first chunk (chars)': first.view.length,
			'whole view (chars)': capture.lines.reduce((n, line) => n + line.t.length + 1, 0),
			'refs in first chunk': refs.length,
			'refs in whole view': refsIn(capture.lines.map((line) => line.t).join('\n')).length,
			chunks: chunks(capture.lines, capture.vh, capture.scrollY),
			'more below': first.more ? `${first.more.screens} screens, ${first.more.chars} chars` : '-',
			'chunk limit (chars)': VIEW_MAX_CHARS,
			'extraction (ms)': ms
		},
		unreffed: (await views.evaluateMain(page, findUnreffed)) ?? [],
		hidden: inspect.filter((info) => info && !info.visible),
		repeats: repeats(capture.lines),
		inspect
	};
}

/** How many chunks the whole view makes from the current position */
function chunks(lines: ViewLine[], vh: number, start: number): number {
	let count = 0;
	for (let at = start, first = true; count < 200; first = false) {
		count++;
		const chunk = chunkView(lines, { start: at, vh, first });
		if (!chunk.more || chunk.end <= at) break;
		at = chunk.end;
	}
	return count;
}

function repeats(lines: ViewLine[]): { lines: [string, number][]; names: [string, number][] } {
	const count = (items: string[]) => {
		const counts = new Map<string, number>();
		for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1);
		return [...counts].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]);
	};
	const texts = lines.map((line) => line.t).filter((t) => t.length > 3 && !/^(---|\[\/)/.test(t));
	const names = texts.flatMap((t) =>
		[...t.matchAll(/\[(?!\w+ ")([^[\]]+?)(?: → \S+)? (?:f\d+)?e\d+[^\]]*\]/g)].map((m) => m[1]!)
	);
	return { lines: count(texts).slice(0, 30), names: count(names).slice(0, 30) };
}

function html(list: Report[]): string {
	const esc = (value: unknown) =>
		String(value ?? '').replace(
			/[&<>"]/g,
			(c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!
		);
	const table = (head: string[], rows: unknown[][]) =>
		rows.length === 0
			? '<p class="ok">None.</p>'
			: `<table><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr>${rows
					.map((row) => `<tr>${row.map((cell) => `<td>${esc(cell)}</td>`).join('')}</tr>`)
					.join('')}</table>`;
	const box = (b: { x: number; y: number; width: number; height: number } | null) =>
		b
			? `${Math.round(b.x)},${Math.round(b.y)} ${Math.round(b.width)}×${Math.round(b.height)}`
			: '-';
	const sections = list.map((r) => {
		const title = `<h2>${esc(r.target.name)} <small>${esc(r.title)} — <a href="${esc(r.target.url)}">${esc(r.target.url)}</a></small></h2>`;
		if (r.error) return `<section>${title}<p class="bad">${esc(r.error)}</p></section>`;
		const unreffed = (r.unreffed ?? []).map((u) => [u.tag, u.why, u.text, box(u.box)]);
		const hidden = (r.hidden ?? []).map((h) => [h.ref, h.tag, h.role, h.name, box(h.box)]);
		const inspect = (r.inspect ?? []).filter(Boolean).map((i) => [
			i.ref,
			i.tag,
			i.role,
			i.name,
			Object.entries(i.attributes)
				.map(([key, value]) => `${key}="${value}"`)
				.join(' '),
			i.classes.join(' '),
			box(i.box),
			i.visible ? 'yes' : 'NO',
			i.coveredBy ?? '',
			i.locators[0]
				? `${i.locators[0].code}${i.locators[0].count > 1 ? ` (${i.locators[0].count})` : ''}`
				: ''
		]);
		return `<section>${title}
<div class="pair"><img src="data:image/jpeg;base64,${r.shot}" alt="Screenshot with ${r.marks} ref marks"><pre>${esc(r.view)}</pre></div>
<h3>(d) Size</h3>${table(['', ''], Object.entries(r.sizes ?? {}))}
<h3>(a) Visible clickable elements without a ref (${unreffed.length})</h3>
${table(['tag', 'why', 'text', 'box'], unreffed)}
<h3>(b) Refs whose element is not visible (${hidden.length})</h3>
${table(['ref', 'tag', 'role', 'name', 'box'], hidden)}
<h3>(c) Repeated lines and link names</h3>
${table(['line', 'times'], r.repeats?.lines ?? [])}${table(['link name', 'times'], r.repeats?.names ?? [])}
<details><summary>Inspect: every ref of the first chunk (${inspect.length})</summary>
${table(['ref', 'tag', 'role', 'name', 'attributes', 'classes', 'box', 'visible', 'covered by', 'locator'], inspect)}
</details></section>`;
	});
	return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Page view audit</title>
<style>
body{font:14px/1.4 system-ui,sans-serif;margin:16px;color:#1d1d1f;background:#fff}
section{border-top:2px solid #ccc;padding-top:8px;margin-top:24px}
.pair{display:grid;grid-template-columns:minmax(0,1.3fr) minmax(0,1fr);gap:12px;align-items:start}
.pair img{width:100%;border:1px solid #ccc}
pre{white-space:pre-wrap;word-break:break-word;font:12px/1.35 ui-monospace,monospace;background:#f6f6f6;padding:8px;max-height:90vh;overflow:auto;margin:0}
table{border-collapse:collapse;font-size:12px;margin:4px 0}td,th{border:1px solid #ddd;padding:2px 6px;text-align:left;vertical-align:top}
.ok{color:#2d6a4f}.bad{color:#b00020}small{font-weight:normal;color:#555}
@media (max-width:900px){.pair{grid-template-columns:1fr}}
</style></head><body><h1>Page view audit</h1><p>${new Date().toISOString()} — ${list.length} pages</p>${sections.join('\n')}</body></html>`;
}

type Unreffed = { tag: string; text: string; why: string; box: Mark };

/** Runs in the main frame (isolated world): visible clickable elements on screen that no ref covers */
function findUnreffed(s: ViewState): Unreffed[] {
	const out: Unreffed[] = [];
	const hasRef = (el: Element) => {
		for (
			let a: Element | null = el;
			a;
			a = a.assignedSlot ?? a.parentElement ?? ((a.getRootNode() as ShadowRoot).host || null)
		)
			if (s.ids.has(a)) return true;
		return [...el.querySelectorAll('*')].some((child) => s.ids.has(child));
	};
	const ROLES = /^(button|link|checkbox|radio|switch|tab|menuitem|option|combobox|textbox|slider)$/;
	for (const el of document.querySelectorAll('body *')) {
		const tabindex = el.getAttribute('tabindex');
		const parent = el.parentElement;
		const why =
			(el.tagName === 'A' && el.hasAttribute('href')) ||
			/^(BUTTON|SELECT|TEXTAREA)$/.test(el.tagName)
				? el.tagName.toLowerCase()
				: el.tagName === 'INPUT' && (el as HTMLInputElement).type !== 'hidden'
					? 'input'
					: ROLES.test(el.getAttribute('role') || '')
						? `role=${el.getAttribute('role')}`
						: el.hasAttribute('onclick')
							? 'onclick'
							: tabindex !== null && Number(tabindex) >= 0
								? 'tabindex'
								: getComputedStyle(el).cursor === 'pointer' &&
									  (!parent || getComputedStyle(parent).cursor !== 'pointer')
									? 'cursor:pointer'
									: '';
		if (!why || /^I?FRAME$/.test(el.tagName)) continue;
		const r = el.getBoundingClientRect();
		if (
			r.width < 4 ||
			r.height < 4 ||
			r.bottom <= 0 ||
			r.top >= innerHeight ||
			r.right <= 0 ||
			r.left >= innerWidth
		)
			continue;
		if (
			el.checkVisibility &&
			!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
		)
			continue;
		// Covered by something else at its centre: not reachable either
		const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
		if (!hit || (hit !== el && !el.contains(hit) && !hit.contains(el)) || hasRef(el)) continue;
		const text = ((el as HTMLElement).innerText || el.getAttribute('aria-label') || '').replace(
			/\s+/g,
			' '
		);
		out.push({
			tag: el.tagName.toLowerCase(),
			text: text.trim().slice(0, 60),
			why,
			box: { ref: '', x: r.left, y: r.top, width: r.width, height: r.height }
		});
		if (out.length >= 200) break;
	}
	return out;
}
