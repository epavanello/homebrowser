/**
 * The page view's rules on real pages, in a headless Chromium: CHROME_PATH, else patchright's
 * own browser (`npx patchright install chromium`). Skipped when neither is there.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { chromium, type Browser } from 'patchright';
import { PageViews } from './view.ts';

const executable = process.env.CHROME_PATH || chromium.executablePath();
const skip = existsSync(executable) ? false : `no Chromium at ${executable} (set CHROME_PATH)`;
let browser: Browser | null = null;
before(async () => {
	if (!skip) browser = await chromium.launch({ executablePath: executable });
});
after(async () => {
	await browser?.close();
});

async function view(body: string, css = ''): Promise<string> {
	const page = await browser!.newPage({ viewport: { width: 1280, height: 800 } });
	try {
		await page.setContent(
			`<!doctype html><html><head><meta charset="utf-8"><style>body{font:16px/1.3 sans-serif;margin:8px}${css}</style></head><body>${body}</body></html>`
		);
		return (await new PageViews().current(page)).view;
	} finally {
		await page.close();
	}
}

const SR_ONLY =
	'.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(1px,1px,1px,1px)}';

test(
	'links: a card overlay and its title link are one; a link in prose stays',
	{ skip },
	async () => {
		const text = await view(
			`<div class="card"><a class="overlay" href="https://shop.example/p/1"><span class="sr">Printer X</span></a>
		<h2><a href="https://shop.example/p/1">Printer X</a></h2><p>499 €</p>
		<a href="https://shop.example/p/1#reviews">12 reviews</a></div>
		<p>By continuing you accept the <a href="https://shop.example/terms">Terms</a> of the shop.</p>
		<footer><a href="https://shop.example/terms">Terms</a> · <a href="https://shop.example/x">X</a> · <a href="https://shop.example/terms">Terms</a></footer>`,
			`${SR_ONLY}.card{position:relative;width:300px}.overlay{position:absolute;inset:0}`
		);
		assert.equal(text.match(/Printer X/g)?.length, 1, text);
		assert.match(text, /## \[Printer X · 499 €(?: → \S+)? e\d+\]/);
		assert.match(text, /\[12 reviews(?: → \S+)? e\d+\]/);
		assert.match(text, /accept the \[Terms(?: → \S+)? e\d+\] of the shop/);
		assert.match(text, /\[Terms e\d+\] · \[X e\d+\] · \[Terms e\d+\]/);
		assert.doesNotMatch(text, /· ·/);
	}
);

test('aria-hidden: a visible price inside it is read, its 1px copy is not', { skip }, async () => {
	const text = await view(
		`<p><span class="sr">495,00€</span><span aria-hidden="true">495,00 €</span></p>
		<a href="https://shop.example/o"><span class="sr">1.339,99€</span><span aria-hidden="true">1.339,99 €</span></a>
		<button aria-label="Close"><span aria-hidden="true" class="icons">close</span></button>`,
		SR_ONLY
	);
	assert.match(text, /^495,00 €$/m);
	assert.match(text, /\[1\.339,99 €(?: → \S+)? e\d+\]/);
	assert.match(text, /\[button "Close" e\d+\]/);
});

test(
	'br breaks lines; spans apart on screen stay apart; invisible characters go',
	{ skip },
	async () => {
		const text = await view(
			`<p>Pros:<br>- Fast<br>- Quiet</p>
		<p><span style="margin-right:8px">Missing:</span><s>x2d</s></p>
		<label>Search in ⁨r/BambuLab⁩​ <input aria-label="Search in ⁨r/BambuLab⁩"></label>`
		);
		assert.match(text, /^Pros:\n- Fast\n- Quiet$/m);
		assert.match(text, /Missing: x2d/);
		assert.match(text, /\[textbox "Search in r\/BambuLab" e\d+\]/);
		assert.doesNotMatch(text, /[⁦-⁩​]/);
	}
);

test(
	'clickable elements without a role get refs, named by their text, with state',
	{ skip },
	async () => {
		const text = await view(
			`<div class="v" role="radio" aria-checked="true" tabindex="0"><b>Combo</b><div>€749</div></div>
		<div class="v" onclick="1"><b>Bundle</b><div>€999</div></div>
		<div class="v" style="cursor:pointer"><b>Care</b></div>
		<div class="row"><div class="c selected" style="cursor:pointer">Black</div><div class="c" style="cursor:pointer">White</div></div>
		<div jsaction="click:x" class="card"><h3>Printer Y</h3><div>549 €</div><a href="https://shop.example/s">From Shop</a></div>
		<div style="cursor:pointer"><button>Add to cart</button></div>
		<div tabindex="0" style="height:2000px">Huge</div>`,
			'.v,.c,.card{border:1px solid #888;padding:6px;width:200px}'
		);
		assert.match(text, /\(x\) Combo · €749 e\d+/);
		assert.match(text, /\[Bundle · €999 e\d+\]/);
		assert.match(text, /\[button "Care" e\d+\]/);
		assert.match(text, /\[button "Black" e\d+ selected\] \[button "White" e\d+\]/);
		assert.match(text, /## \[Printer Y · 549 € e\d+\] \[From Shop(?: → \S+)? e\d+\]/);
		assert.match(text, /^\[button "Add to cart" e\d+\]$/m);
		assert.match(text, /^Huge$/m);
	}
);

test(
	'modal: aria-modal or an overlay over the middle, not a role=dialog sidebar',
	{ skip },
	async () => {
		const sidebar = await view(
			`<div role="dialog" aria-label="Filters"><h3>Brand</h3><label><input type="checkbox"> Acme</label></div><p>Results</p>`
		);
		assert.doesNotMatch(sidebar, /\[dialog|page behind/);
		assert.match(sidebar, /### Brand/);
		const cookie = await view(
			`<p>Page</p><div class="cookie-wall" style="position:fixed;inset:0;background:#fff"><p>We use cookies</p><button>Accept</button></div>`
		);
		assert.match(
			cookie,
			/^\[dialog ""\]\nWe use cookies\n\[button "Accept" e\d+\]\n\[\/dialog\]\n--- page behind the dialog ---/
		);
		const aria = await view(
			`<p>Page</p><div role="dialog" aria-modal="true" aria-label="Sign in" style="position:absolute;top:0;left:0;width:300px;height:200px"><p>Hello</p></div>`
		);
		assert.match(aria, /^\[dialog "Sign in"\]/);
	}
);

test(
	'fields: sliders, radios, unlabelled checkboxes, steppers, echoed labels',
	{ skip },
	async () => {
		const text = await view(
			`<label for="min">Min price</label><input id="min" type="range" min="0" max="143" value="20">
		<label><input type="radio" name="r" checked> All</label><label><input type="radio" name="r"> Prime</label>
		<div><input type="checkbox"><span>Add care (2 years)</span></div>
		<select><option>A</option><option>B</option></select><label><input type="checkbox"> Newsletter</label>
		<div class="q"><button>−</button><input type="number" value="1" aria-label="Quantity"><button><svg width="10" height="10"></svg></button></div>
		<p>From</p><input aria-label="From" placeholder="Station">
		<button class="account-btn"><svg width="16" height="16"></svg></button>`
		);
		assert.match(text, /\[slider "Min price" = 20 min=0 max=143 e\d+\]/);
		assert.doesNotMatch(text, /^Min price/m);
		assert.match(text, /\(x\) All e\d+ \( \) Prime e\d+/);
		assert.match(text, /^\[ \] Add care \(2 years\) e\d+$/m);
		assert.doesNotMatch(text, /\] on e\d/);
		assert.match(text, /options: A \| B\n\[ \] Newsletter e\d+/);
		assert.match(
			text,
			/\[button "decrease quantity" e\d+\] \[number "Quantity" = "1" e\d+\] \[button "increase quantity" e\d+\]/
		);
		assert.doesNotMatch(text, /^From$/m);
		assert.match(text, /\[button "\(icon: account\)" e\d+\]/);
	}
);

test(
	'thumbnails: a heading named like them stays, a run of them is one line',
	{ skip },
	async () => {
		const thumbs = Array.from(
			{ length: 6 },
			(_, i) => `<a href="#i${i}"><img alt="Printer Z" width="40" height="40"></a>`
		).join('');
		const text = await view(
			`<div>${thumbs}</div><h1>Printer Z</h1>
		<p><a href="https://shop.example/c">Earn 749 credits</a> Earn 749 credits</p>`
		);
		assert.match(text, /^\[Printer Z e\d+\] ×6$/m);
		assert.match(text, /^# Printer Z$/m);
		assert.match(text, /^\[Earn 749 credits(?: → \S+)? e\d+\]$/m);
	}
);

test('layout: a right column on the first screen comes before the fold', { skip }, async () => {
	const text = await view(
		`<div style="display:flex"><main style="flex:1"><p>Left top</p><div style="height:1500px"></div><p>Left bottom</p></main>
		<aside style="width:300px"><p>Right top</p></aside></div>`
	);
	const lines = text.split('\n');
	assert.ok(lines.indexOf('Right top') < lines.indexOf('--- fold ---'), text);
	assert.ok(lines.indexOf('Left bottom') > lines.indexOf('--- fold ---'), text);
});

test('hidden controls: an off-canvas menu slid away is not in the view', { skip }, async () => {
	const text = await view(
		`<div style="position:fixed;top:0;right:0;width:300px;height:100%;visibility:hidden;transform:translateX(300px)">
		<button aria-label="Close menu"><span>x</span></button><a href="https://shop.example/m">Menu link</a></div><p>Body</p>`
	);
	assert.doesNotMatch(text, /Close menu|Menu link/);
});
