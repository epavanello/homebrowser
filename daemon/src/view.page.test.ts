/**
 * The page view's rules on real pages, in a headless Chromium: CHROME_PATH, else patchright's
 * own browser (`npx patchright install chromium`). Skipped when neither is there.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { chromium, type Browser } from 'patchright';
import { PageViews } from './views.ts';

const executable = process.env.CHROME_PATH || chromium.executablePath();
const skip = existsSync(executable) ? false : `no Chromium at ${executable} (set CHROME_PATH)`;
let browser: Browser | null = null;
before(async () => {
	if (!skip) browser = await chromium.launch({ executablePath: executable });
});
after(async () => {
	await browser?.close();
});

async function view(body: string, css = '', scroll = 0): Promise<string> {
	const page = await browser!.newPage({ viewport: { width: 1280, height: 800 } });
	try {
		await page.setContent(
			`<!doctype html><html><head><meta charset="utf-8"><style>body{font:16px/1.3 sans-serif;margin:8px}${css}</style></head><body>${body}</body></html>`
		);
		if (scroll) await page.evaluate((y) => scrollTo(0, y), scroll);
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
		<button aria-label="Close"><span aria-hidden="true" class="icon">close</span></button>`,
		`${SR_ONLY}.icon{font-family:"Material Icons",monospace}`
	);
	assert.equal(text.match(/495,00/g)?.length, 1, text);
	assert.match(text, /\[1\.339,99 ?€(?: → \S+)? e\d+\]/);
	assert.match(text, /\[button "Close" e\d+\]/);
});

test(
	'br breaks lines; spans apart stay apart; struck text; invisible characters go',
	{ skip },
	async () => {
		const text = await view(
			`<p>Pros:<br>- Fast<br>- Quiet</p>
		<p><span style="margin-right:8px">Missing:</span><s>x2d</s></p>
		<label>Search in ⁨r/BambuLab⁩​ <input aria-label="Search in ⁨r/BambuLab⁩"></label>`
		);
		assert.match(text, /^Pros:\n- Fast\n- Quiet$/m);
		assert.match(text, /Missing: ~~x2d~~/);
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
		<div tabindex="0" class="card"><h3>Printer Y</h3><div>549 €</div><a href="https://shop.example/s">From Shop</a></div>
		<div style="cursor:pointer"><button>Add to cart</button></div>
		<div tabindex="0" style="height:2000px">Huge</div>`,
			'.v,.c,.card{border:1px solid #888;padding:6px;width:200px}'
		);
		assert.match(text, /\(x\) Combo · €749 e\d+/);
		assert.match(text, /\[Bundle · €999 e\d+\]/);
		assert.match(text, /\[button "Care" e\d+\]/);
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
	'fields: sliders, radios, unlabelled checkboxes, numbers, echoed labels, icon hints',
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
			/\[button "−" e\d+\] \[number "Quantity" = "1" e\d+\] \[button "\(icon\)" e\d+\]/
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

test(
	'values drawn in pieces read from their screen-reader copy; struck-through text',
	{ skip },
	async () => {
		const text = await view(
			`<a href="https://shop.example/dp/1"><span class="price"><span class="sr">495,00 €</span><span aria-hidden="true"><span>495<span class="dec">,</span></span><span class="up">00</span><span class="up">€</span></span></span><div class="ib"><span>Consigl.:</span> <span class="price old"><span class="sr">559,00 €</span><span aria-hidden="true">559,00€</span></span></div></a>
		<p>Prezzo: <span class="price"><span class="sr">19,99 €</span><span aria-hidden="true"><span>19<span class="dec">,</span></span><span>99</span><span>€</span></span></span> (19,99 €/kg)</p>`,
			`${SR_ONLY}.price{font-size:28px}.dec{display:none}.up{position:relative;top:-.75em;font-size:13px}.ib{display:inline-block}.old [aria-hidden]{text-decoration:line-through;font-size:14px}`
		);
		assert.match(text, /\[495,00 € Consigl\.: ~~559,00 €~~(?: → \S+)? e\d+\]/);
		assert.match(text, /^Prezzo: 19,99 € \(19,99 €\/kg\)$/m);
	}
);

test(
	'pinned: only what is on screen and not covered, bars grouped at the top or bottom',
	{ skip },
	async () => {
		const rules = Array.from({ length: 14 }, (_, i) => `<li>Rule ${i + 1}</li>`).join('');
		const text = await view(
			`<div id="hdr">Site header</div>
		<div class="wrap"><main><section class="ads"><h2>Sponsored results</h2><p>Ad one</p><p style="height:500px">Ad two</p></section>
		<p>First result</p><p>Second result</p><div style="height:900px"></div><p>Far result</p><div style="height:900px"></div></main>
		<aside><h3>Rules</h3><ol>${rules}</ol></aside></div>
		<div id="bar"><button>Add to cart</button></div>`,
			`#hdr{position:fixed;top:0;left:0;right:0;height:60px;background:#fff;z-index:5}
		.wrap{display:flex;padding-top:70px}main{flex:1}aside{width:300px;position:sticky;top:70px;align-self:flex-start}
		aside li{height:60px}.ads h2{position:sticky;top:0;background:#fff;margin:0}
		#bar{position:fixed;bottom:0;left:0;right:0;height:50px;background:#eee}`,
			150
		);
		const lines = text.split('\n');
		assert.equal(lines[0], 'Site header');
		assert.doesNotMatch(text, /Sponsored results/); // stuck under the fixed header
		assert.match(text, /Rule 10\n/);
		assert.doesNotMatch(text, /Rule 1[2-4]/); // below the screen in a stuck sidebar
		assert.match(
			text,
			/^Second result\n### Rules\n[^]*\n\[button "Add to cart" e\d+\]\n--- fold ---\nFar result$/m
		);
	}
);

test(
	'variant pickers: hidden radios under labels, covering radios and selects, radio roles',
	{ skip },
	async () => {
		const text = await view(
			`<fieldset class="pills"><legend>Color</legend><input type="radio" id="c1" name="c" checked><label for="c1">Black</label><input type="radio" id="c2" name="c"><label for="c2">White</label></fieldset>
		<div class="grid"><div class="v"><input type="radio" name="b"><div>Printer</div><div>€549,00</div></div><div class="v"><input type="radio" name="b" checked><div>Combo</div><div>€749,00</div></div></div>
		<div role="radio" aria-checked="true" tabindex="0"><input type="radio" class="sr" checked> Textured plate</div>
		<label class="l"><input type="radio" name="n" checked> Nozzle 0.4 <button type="button" aria-label="Nozzle info">i</button></label>
		<div class="sizes"><button class="size active">S</button><button class="size">M</button></div>
		<span class="scope"><span>All categories</span><select title="Search in"><option>All categories</option><option>Books</option></select></span>`,
			`${SR_ONLY}.pills input{position:absolute;width:1px;height:1px;clip:rect(0,0,0,0);overflow:hidden}
		.grid{display:grid;grid-template-columns:1fr 1fr;gap:8px;width:600px}.v{position:relative;border:1px solid #ccc;padding:8px}
		.v input{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0}
		.l{display:block}.l input{display:none}.scope{position:relative;display:inline-block;padding:4px}
		.scope select{position:absolute;inset:0;width:100%;height:100%;opacity:0}`
		);
		assert.match(text, /\(x\) Black e\d+ \( \) White e\d+/);
		assert.match(text, /^\( \) Printer · €549,00 e\d+\n\(x\) Combo · €749,00 e\d+$/m);
		assert.match(text, /^\(x\) Textured plate e\d+$/m);
		assert.match(text, /^\(x\) Nozzle 0\.4 e\d+ \[button "Nozzle info" e\d+\]$/m);
		// No state from classes: plain buttons
		assert.match(text, /\[button "S" e\d+\] \[button "M" e\d+\]/);
		assert.match(
			text,
			/\[select "Search in" = "All categories" e\d+\] options: All categories \| Books/
		);
		assert.doesNotMatch(text, /^All categories$/m);
	}
);

test(
	'shadow DOM: a vote row in page order, with the count between and the comments link',
	{ skip },
	async () => {
		const text = await view(
			`<x-post><template shadowrootmode="open"><style>.row{display:flex;gap:8px;align-items:center;cursor:pointer}button{width:32px;height:32px}.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}a{display:flex;padding:4px}</style>
		<slot name="title"></slot><div class="row"><span style="display:flex;align-items:center"><button><span class="sr">Upvote</span></button><span>436</span><button><span class="sr">Downvote</span></button></span>
		<a class="comments" href="https://forum.example/p/1#comments"><svg width="12" height="12"></svg><span>230</span></a><slot name="share"></slot></div></template>
		<a slot="title" href="https://forum.example/p/1">A post</a>
		<x-share slot="share"><template shadowrootmode="open"><button><span>Share</span></button></template></x-share></x-post>`
		);
		assert.match(
			text,
			/\[button "Upvote" e\d+\] 436 \[button "Downvote" e\d+\] \[230(?: → \S+)? e\d+\]\s+\[button "Share" e\d+\]/
		);
	}
);

test(
	'names: input buttons labelled by their span, switches, headings after thumbnails',
	{ skip },
	async () => {
		const thumbs = Array.from(
			{ length: 4 },
			(_, i) =>
				`<li><a href="#i${i}" aria-label="Printer Z"><img width="40" height="40" alt=""></a></li>`
		).join('');
		const text = await view(
			`<ul class="t">${thumbs}</ul><h1>Printer Z</h1>
		<span class="ab"><input type="submit" class="abi" aria-labelledby="l1"><span id="l1" class="abt">Accept</span></span>
		<div class="row"><div><div>X2D</div><div>One year extended warranty</div></div><button type="button" role="switch" aria-checked="false" value="on" class="sw"></button></div>
		<div class="q"><button type="button"><svg width="10" height="10"></svg></button><input type="text" inputmode="numeric" aria-label="Quantity" value="1"><button type="button"><svg width="10" height="10"></svg></button></div>`,
			`.t{display:flex;list-style:none}.ab{display:inline-block;position:relative;padding:4px 10px}
		.abi{position:absolute;inset:0;width:100%;height:100%;opacity:.01}.abt{display:block}
		.row{display:flex;justify-content:space-between;width:500px}.sw{width:40px;height:20px}`
		);
		assert.match(text, /^- \[Printer Z e\d+\] ×4$/m);
		assert.match(text, /^# Printer Z$/m);
		assert.match(text, /^\[button "Accept" e\d+\]$/m);
		assert.doesNotMatch(text, /^Accept$/m);
		assert.match(text, /^\[ \] X2D · One year extended warranty e\d+$/m);
	}
);

test(
	'links: an overlay link and the covered title link with more words are one',
	{ skip },
	async () => {
		const text = await view(
			`<div class="post"><a class="overlay" href="https://forum.example/p/2"><span class="sr">Huge print</span></a>
		<h2><a href="https://forum.example/p/2?utm=feed">Huge print <span>Showcase</span></a></h2><div style="height:400px"></div></div>`,
			`${SR_ONLY}.post{position:relative;width:900px}.overlay{position:absolute;inset:0}`
		);
		assert.equal(text.match(/Huge print/g)?.length, 1, text);
	}
);

test(
	'ARIA wins: a hidden checkbox with role=button is a button; a stacked switch label is said once',
	{ skip },
	async () => {
		const text = await view(
			`<nav><div class="menu"><input type="checkbox" id="m" role="button" aria-label="Main menu"><label for="m">Main menu</label></div></nav>
		<div class="row"><div><div>X2D</div><div>One year extended warranty</div></div><button type="button" role="switch" aria-checked="false" class="sw"></button></div>`,
			`.menu{position:relative}.menu input{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0}
		.row{display:flex;justify-content:space-between;width:500px}.sw{width:40px;height:20px}`
		);
		assert.match(text, /^nav: \[button "Main menu" e\d+\]$/m);
		assert.match(text, /^\[ \] X2D · One year extended warranty e\d+$/m);
		assert.doesNotMatch(text, /^X2D$/m);
	}
);

test(
	'an overlay link over a card with screen-reader copies: one item; a filter link shows its checkbox',
	{ skip },
	async () => {
		const text = await view(
			`<ul><li><a href="/s?brand=acme"><label><input type="checkbox" class="hide"><i class="box"></i><span>Acme</span></label></a></li></ul>
		<div class="card"><a class="overlay" href="/dp/A1"><span class="sr">Printer X</span></a>
		<h2><a href="/dp/A1">Printer X</a></h2>
		<div><span><span class="sr">495,00€</span><span aria-hidden="true">495,00 €</span></span></div></div>`,
			`${SR_ONLY}.hide{opacity:0;position:absolute;width:1px}.box{display:inline-block;width:12px;height:12px;border:1px solid}
		.card{position:relative;width:300px;height:200px}.overlay{position:absolute;inset:0}`
		);
		assert.match(text, /^- \[ \] Acme e\d+$/m);
		assert.match(text, /^## \[Printer X · 495,00€ e\d+\]$/m);
		assert.equal(text.match(/495/g)?.length, 1, text);
	}
);
