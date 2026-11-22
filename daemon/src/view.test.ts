import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	chunkView,
	collapseRepeats,
	fieldLabel,
	findInView,
	linkLabel,
	Lock,
	normalizeBox,
	linkUrl,
	refsIn,
	repeatShortener,
	selectLabel,
	shortUrl,
	sliderLabel,
	type ViewLine
} from './view.ts';

const PAGE = 'https://www.google.com/search?q=x';

test('short URLs: host and path for other sites, no query string, long paths cut', () => {
	assert.equal(shortUrl('https://www.example.com/a/b/?utm_source=x&id=3', PAGE), 'example.com/a/b');
	assert.equal(shortUrl('https://shop.example.com/', PAGE), 'shop.example.com');
	const long = shortUrl(`https://example.com/${'segment/'.repeat(10)}`, PAGE);
	assert.equal(long, 'example.com/segment/segment/segment/segment/segment/seg…');
	assert.equal(
		shortUrl('https://it.wikipedia.org/wiki/Stampa_%C3%A8', PAGE),
		'it.wikipedia.org/wiki/Stampa_è'
	);
});

test('short URLs: same site is a path, redirectors are unwrapped, opaque ones give nothing', () => {
	assert.equal(shortUrl('/maps?q=x', PAGE), '/maps');
	assert.equal(shortUrl('https://www.google.com/', PAGE), '/');
	assert.equal(
		shortUrl('https://www.google.com/url?q=https://www.reddit.com/r/x/&sa=U', PAGE),
		'reddit.com/r/x'
	);
	assert.equal(shortUrl('https://www.google.com/aclk?sa=l&ai=abc', PAGE), '');
	assert.equal(shortUrl('/a/b?x=1', 'https://www.google.com/goto'), '/a/b');
	assert.equal(shortUrl('https://ads.example.net/goto?id=1', PAGE), '');
	assert.equal(shortUrl('javascript:void(0)', PAGE), '');
	assert.equal(shortUrl('mailto:info@example.com?subject=hi', PAGE), 'mailto:info@example.com');
	assert.equal(shortUrl('http://[bad', PAGE), '');
});

test('link URLs: shown for standalone external links only, host only inside running text', () => {
	const link = {
		full: 'example.com/a/b',
		cite: '',
		samePage: false,
		standalone: true,
		shown: false,
		image: false
	};
	assert.equal(linkUrl(link), 'example.com/a/b');
	assert.equal(linkUrl({ ...link, standalone: false }), 'example.com');
	assert.equal(linkUrl({ ...link, shown: true }), '');
	assert.equal(linkUrl({ ...link, image: true }), '');
	assert.equal(linkUrl({ ...link, full: '/same/site' }), '');
	assert.equal(linkUrl({ ...link, samePage: true }), '');
	// An opaque redirector: the host the page itself shows
	assert.equal(
		linkUrl({ ...link, full: '', cite: 'reddit.com/r/BambuLab' }),
		'reddit.com/r/BambuLab'
	);
});

test('labels: links, fields, selects', () => {
	assert.equal(linkLabel('Docs', 'example.com/docs', 'e3', ''), '[Docs → example.com/docs e3]');
	assert.equal(linkLabel('Home', '', 'f1e2', ' current'), '[Home f1e2 current]');
	assert.equal(linkLabel('x'.repeat(200), '', 'e1', '').length, 145);
	assert.equal(
		fieldLabel({
			kind: 'combobox',
			label: 'From',
			value: 'Milano',
			placeholder: 'Station',
			autocomplete: 'off',
			ref: 'e7',
			states: ' required invalid',
			description: 'Choose a station from the list'
		}),
		'[combobox "From" = "Milano" placeholder="Station" e7 required invalid] (Choose a station from the list)'
	);
	assert.equal(
		fieldLabel({
			kind: 'email',
			label: 'Email',
			value: '',
			placeholder: 'Email',
			autocomplete: 'email',
			ref: 'e2',
			states: '',
			description: ''
		}),
		'[email "Email" autocomplete=email e2]'
	);
	const options = Array.from({ length: 15 }, (_, i) => `Option ${i + 1}`);
	assert.equal(
		selectLabel('Size', ['Option 2'], options, 'e4', ''),
		'[select "Size" = "Option 2" e4] options: Option 1 | Option 2 | Option 3 | Option 4 | Option 5 | Option 6 | Option 7 | Option 8 | Option 9 | Option 10 | Option 11 | Option 12 +3'
	);
});

test('labels repeated in a view are shortened after the first time', () => {
	const short = repeatShortener();
	assert.equal(short('About this result'), 'About this result');
	assert.equal(short('Informazioni su questo risultato'), 'Informazioni su questo risultato');
	assert.equal(short('Informazioni su questo risultato'), 'Informazioni s…');
	assert.equal(short('Translate'), 'Translate');
	assert.equal(short('Translate'), 'Translate');
});

const lines = (count: number, every: number, text = (i: number) => `line ${i}`): ViewLine[] =>
	Array.from({ length: count }, (_, i) => ({ t: text(i), y: i * every }));

test('chunks: four screens from the start, the fold after the first, what is left below', () => {
	const page = lines(100, 100); // 100 lines, one every 100 px: 10 000 px
	const chunk = chunkView(page, { start: 0, vh: 800, first: true });
	const shown = chunk.text.split('\n');
	assert.equal(shown[0], 'line 0');
	assert.equal(shown[8], '--- fold ---');
	assert.equal(shown.at(-1), 'line 31');
	assert.equal(chunk.end, 3200);
	assert.deepEqual(chunk.more, { screens: 9, chars: 68 * 8 });
	assert.equal(chunk.above, null);
	const next = chunkView(page, { start: chunk.end, vh: 800, first: false });
	assert.equal(next.text.split('\n')[0], 'line 32');
	const last = chunkView(page, { start: 9600, vh: 800, first: false });
	assert.equal(last.more, null);
});

test('chunks: cut at a line boundary under the size limit, the rest starts the next chunk', () => {
	const page = lines(40, 50, (i) => `${i} ${'x'.repeat(98)}`); // ~101 chars per line
	const chunk = chunkView(page, { start: 0, vh: 800, first: true, maxChars: 1000 });
	assert.ok(chunk.text.length <= 1000);
	const shownLast = chunk.text.split('\n').at(-1)!;
	const nextStart = chunkView(page, { start: chunk.end, vh: 800, first: false, maxChars: 1000 });
	const nextFirst = nextStart.text.split('\n').find((line) => line !== '--- fold ---')!;
	assert.equal(Number(nextFirst.split(' ')[0]), Number(shownLast.split(' ')[0]) + 1);
});

test('chunks: the modal dialog always comes first, pinned lines only in the first chunk', () => {
	const page: ViewLine[] = [
		{ t: '[dialog "Cookies"]', y: -1, dialog: true },
		{ t: '--- page behind the dialog ---', y: -1, dialog: true },
		{ t: 'nav: [Home e1]', y: 0, pinned: true },
		...lines(60, 100)
	];
	const first = chunkView(page, { start: 0, vh: 800, first: true });
	assert.match(
		first.text,
		/^\[dialog "Cookies"\]\n--- page behind the dialog ---\nnav: \[Home e1\]\nline 0/
	);
	const second = chunkView(page, { start: first.end, vh: 800, first: false });
	assert.match(second.text, /^\[dialog "Cookies"\]/);
	assert.doesNotMatch(second.text, /nav:/);
});

test('chunks: from a scrolled position, what is above is reported', () => {
	const chunk = chunkView(lines(50, 100), { start: 1600, vh: 800, first: true });
	assert.equal(chunk.text.split('\n')[0], 'line 16');
	assert.deepEqual(chunk.above, { screens: 2, chars: 16 * 7 - 10 + 16 });
});

test('find: matching lines with context and refs, case and accents ignored', () => {
	const view = [
		'# Orari',
		'Partenza da',
		'[combobox "Partenza" = "Milano" e7]',
		'[option "Milano Centrale" e8] [option "Milano Porta Garibaldi" e9]',
		'Arrivo a',
		'[combobox "Arrivo" e10]',
		'Città più vicina: Milàno'
	];
	const found = findInView(view, 'milano centrale');
	assert.equal(found.matches, 1);
	assert.equal(found.text, view.slice(2, 5).join('\n'));
	const accents = findInView(view, 'citta');
	assert.equal(accents.text, view.slice(5).join('\n'));
	const words = findInView(view, 'garibaldi porta');
	assert.equal(words.matches, 1);
	assert.equal(findInView(view, 'roma').text, '');
	assert.equal(findInView(view, 'combobox').text, view.slice(1).join('\n'));
	const apart = findInView([...view, 'a', 'b', 'c', '[combobox "Via" e11]'], 'combobox');
	assert.equal(apart.matches, 3);
	assert.equal(apart.text.split('\n').slice(-3).join('\n'), '…\nc\n[combobox "Via" e11]');
});

test('find: the output is capped', () => {
	const view = Array.from({ length: 500 }, (_, i) => `match ${i} ${'y'.repeat(80)}`);
	const found = findInView(view, 'match', 2000);
	assert.equal(found.matches, 500);
	assert.ok(found.shown < 500);
	assert.ok(found.text.length <= 2100);
});

test('lock: tasks run one at a time in order, and a failure does not stop the next', async () => {
	const lock = new Lock();
	const log: string[] = [];
	const step = (name: string, ms: number, fail = false) =>
		lock.run(async () => {
			log.push(`${name}:start`);
			await new Promise((resolve) => setTimeout(resolve, ms));
			log.push(`${name}:end`);
			if (fail) throw new Error(name);
			return name;
		});
	const results = await Promise.allSettled([step('a', 20), step('b', 1, true), step('c', 1)]);
	assert.deepEqual(log, ['a:start', 'a:end', 'b:start', 'b:end', 'c:start', 'c:end']);
	assert.deepEqual(
		results.map((result) => result.status),
		['fulfilled', 'rejected', 'fulfilled']
	);
});

test('boxes: CSS px of the main frame become fractions of its viewport', () => {
	const viewport = { width: 1000, height: 800 };
	assert.deepEqual(normalizeBox({ x: 100, y: 200, width: 250, height: 40 }, viewport), {
		x: 0.1,
		y: 0.25,
		width: 0.25,
		height: 0.05
	});
	// Off screen keeps its real extent (the viewer clips), rounded to 4 decimals
	assert.deepEqual(normalizeBox({ x: -50, y: 900, width: 1 / 3, height: 10 }, viewport), {
		x: -0.05,
		y: 1.125,
		width: 0.0003,
		height: 0.0125
	});
	assert.equal(normalizeBox(null, viewport), null);
	assert.equal(normalizeBox({ x: 0, y: 0, width: 1, height: 1 }, null), null);
	assert.equal(normalizeBox({ x: 0, y: 0, width: 1, height: 1 }, { width: 0, height: 800 }), null);
	assert.equal(normalizeBox({ x: NaN, y: 0, width: 1, height: 1 }, viewport), null);
});

test('labels: sliders with their value and range', () => {
	assert.equal(
		sliderLabel('Min price', '20', '0', '143', 'e6', ''),
		'[slider "Min price" = 20 min=0 max=143 e6]'
	);
	assert.equal(
		sliderLabel('Volume', '', '', '', 'f1e2', ' disabled'),
		'[slider "Volume" f1e2 disabled]'
	);
});

test('chunks: screen by screen, a right column on the first screen before the fold', () => {
	const page: ViewLine[] = [
		{ t: 'left 1', y: 100 },
		{ t: 'left 2', y: 900 },
		{ t: 'left 3', y: 1700 },
		{ t: 'right 1', y: 120 },
		{ t: 'right 2', y: 1000 }
	];
	const chunk = chunkView(page, { start: 0, vh: 800, first: true });
	assert.deepEqual(chunk.text.split('\n'), [
		'left 1',
		'right 1',
		'--- fold ---',
		'left 2',
		'right 2',
		'left 3'
	]);
});

test('chunks: pinned lines (stuck sticky panels) only in the first chunk, and only in range', () => {
	const page: ViewLine[] = [
		{ t: 'toc', y: 0, pinned: true },
		{ t: 'far sticky bar', y: 9000, pinned: true },
		...lines(80, 100)
	];
	const first = chunkView(page, { start: 0, vh: 800, first: true });
	assert.match(first.text, /^toc\nline 0/);
	assert.doesNotMatch(first.text, /far sticky bar/);
	const second = chunkView(page, { start: first.end, vh: 800, first: false });
	assert.doesNotMatch(second.text, /toc|far sticky bar/);
});

test('repeats: a run of the same link becomes one with a count, in a line or across lines', () => {
	const page: ViewLine[] = [
		{ t: '[Printer e3] [Printer e4] [Printer e5] [Other e6]', y: 0 },
		{ t: '[Thumb → x.com/a e7]', y: 10 },
		{ t: '[Thumb → x.com/a e8]', y: 20 },
		{ t: '[Thumb → x.com/a e9] ×2', y: 30 },
		{ t: '# Printer', y: 40 },
		{ t: '[button "Reply" e10] [button "Reply" e11]', y: 50 }
	];
	assert.deepEqual(
		collapseRepeats(page).map((line) => line.t),
		[
			'[Printer e3] ×3 [Other e6]',
			'[Thumb → x.com/a e7] ×4',
			'# Printer',
			'[button "Reply" e10] [button "Reply" e11]'
		]
	);
});

test('refs of a view, once each, frames included', () => {
	assert.deepEqual(
		refsIn('[Home e1] [button "Go" e2 pressed]\n[x] Remember f1e3\n[Home e1] see e2e tests'),
		['e1', 'e2', 'f1e3']
	);
});

test('chunks: a block crossing the screen line stays whole, on the screen of its top', () => {
	const page: ViewLine[] = [
		{ t: 'card A', y: 600 },
		{ t: 'card B title', y: 700, block: 690 },
		{ t: 'card B tail', y: 950, block: 690 },
		{ t: 'card C', y: 1000 },
		{ t: 'related 1', y: 100 },
		{ t: 'related 9', y: 820 }
	];
	const chunk = chunkView(page, { start: 0, vh: 800, first: true });
	assert.deepEqual(chunk.text.split('\n'), [
		'card A',
		'card B title',
		'card B tail',
		'related 1',
		'--- fold ---',
		'card C',
		'related 9'
	]);
	// The next chunk does not repeat the block; scrolled into it, the first chunk shows its rest
	const next = chunkView(page, { start: 900, vh: 800, first: false });
	assert.doesNotMatch(next.text, /card B/);
	const scrolled = chunkView(page, { start: 900, vh: 800, first: true });
	assert.match(scrolled.text, /^card B tail\ncard C/);
});

test('chunks: pinned bars at the top first, at the bottom before the fold, side panels in place', () => {
	const page: ViewLine[] = [
		{ t: 'header', y: 0, pinned: true },
		{ t: 'main 1', y: 100 },
		{ t: 'buy bar', y: 740, pinned: true, bottom: true },
		{ t: 'main 2', y: 900 },
		{ t: 'sidebar', y: 120, pinned: true, side: true }
	];
	const chunk = chunkView(page, { start: 0, vh: 800, first: true });
	assert.deepEqual(chunk.text.split('\n'), [
		'header',
		'main 1',
		'sidebar',
		'buy bar',
		'--- fold ---',
		'main 2'
	]);
	const short = chunkView(page.slice(0, 3), { start: 0, vh: 800, first: true });
	assert.equal(short.text, 'header\nmain 1\nbuy bar');
});

test('chunks: cuts never lose text, the fold marker and pinned lines count in the size', () => {
	const page: ViewLine[] = [
		{ t: 'bar', y: 0, pinned: true },
		...Array.from({ length: 60 }, (_, i) => ({ t: `${i} ${'x'.repeat(95)}`, y: 100 * i + 10 }))
	];
	const seen: string[] = [];
	let start = 0;
	for (let n = 0; n < 20; n++) {
		const chunk = chunkView(page, { start, vh: 800, first: n === 0, maxChars: 1000 });
		assert.ok(chunk.text.length <= 1000, `chunk ${n}: ${chunk.text.length}`);
		assert.doesNotMatch(chunk.text, /…/);
		seen.push(...chunk.text.split('\n').filter((line) => /^\d+ /.test(line)));
		if (!chunk.more) break;
		start = chunk.end;
	}
	assert.deepEqual(
		seen.map((line) => Number(line.split(' ')[0])),
		Array.from({ length: 60 }, (_, i) => i)
	);
});

test('chunks: a page that loads more when scrolled says so at its end', () => {
	const page = lines(5, 100);
	assert.equal(chunkView(page, { start: 0, vh: 800, first: true }).more, null);
	assert.deepEqual(chunkView(page, { start: 0, vh: 800, first: true, loads: true }).more, {
		screens: 1,
		chars: 0
	});
});

test('repeats: thumbnails as list items collapse too', () => {
	const page: ViewLine[] = [
		{ t: '- [Bambu Lab X2D e6]', y: 0 },
		{ t: '- [Bambu Lab X2D e7]', y: 0 },
		{ t: '- [Bambu Lab X2D e8]', y: 0 },
		{ t: '# Bambu Lab X2D', y: 40 }
	];
	assert.deepEqual(
		collapseRepeats(page).map((line) => line.t),
		['- [Bambu Lab X2D e6] ×3', '# Bambu Lab X2D']
	);
});
