/**
 * Audit of the agent's page view, for developers: opens each URL in a local Chromium, takes the
 * daemon's real page view (src/view.ts) after the same settle as an agent navigation, and writes
 * an HTML report: the screenshot with each ref of the view boxed and labelled, the view beside
 * it, and automatic checks:
 *   (a) visible clickable elements with no ref (links, buttons, roles, onclick, jsaction,
 *       tabindex, the outermost pointer cursor; on screen and not covered),
 *   (b) refs whose element is not visible,
 *   (c) lines and link names repeated in the whole view,
 *   (d) view sizes and chunks,
 * plus a read-only table about each ref (tag, role, attributes, computed style, box, what covers
 * its centre). Nothing is written into the pages.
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
import { settle } from '../src/agent.ts';
import { chunkView, PageViews, refsIn, type RefInfo, type ViewLine } from '../src/view.ts';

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
	unreffed?: Awaited<ReturnType<PageViews['unreffed']>>;
	hidden?: RefInfo[];
	repeats?: { lines: [string, number][]; names: [string, number][] };
	inspect?: RefInfo[];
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
	const inspect = await views.inspectRefs(page, refs);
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
		unreffed: await views.unreffed(page),
		hidden: inspect.filter((info) => !info.visible),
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
		const hidden = (r.hidden ?? []).map((h) => [
			h.ref,
			h.tag,
			h.display,
			h.visibility,
			h.opacity,
			box(h.box)
		]);
		const inspect = (r.inspect ?? []).map((i) => [
			i.ref,
			i.tag,
			i.role,
			i.attrs,
			i.display,
			i.opacity,
			i.overflow,
			i.position,
			i.cursor,
			box(i.box),
			i.visible ? 'yes' : 'NO',
			i.covering ?? ''
		]);
		return `<section>${title}
<div class="pair"><img src="data:image/jpeg;base64,${r.shot}" alt="Screenshot with ${r.marks} ref marks"><pre>${esc(r.view)}</pre></div>
<h3>(d) Size</h3>${table(['', ''], Object.entries(r.sizes ?? {}))}
<h3>(a) Visible clickable elements without a ref (${unreffed.length})</h3>
${table(['tag', 'why', 'text', 'box'], unreffed)}
<h3>(b) Refs whose element is not visible (${hidden.length})</h3>
${table(['ref', 'tag', 'display', 'visibility', 'opacity', 'box'], hidden)}
<h3>(c) Repeated lines and link names</h3>
${table(['line', 'times'], r.repeats?.lines ?? [])}${table(['link name', 'times'], r.repeats?.names ?? [])}
<details><summary>Inspect: every ref of the first chunk (${inspect.length})</summary>
${table(['ref', 'tag', 'role', 'attributes', 'display', 'opacity', 'overflow', 'position', 'cursor', 'box', 'visible', 'covered by'], inspect)}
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
