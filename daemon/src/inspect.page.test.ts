/**
 * `inspect` on real pages, in a headless Chromium: CHROME_PATH, else patchright's own browser.
 * Skipped when neither is there.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from 'patchright';
import { codeOf, inspectElement } from './inspect.ts';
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

/** The page, its view and an inspector for the first ref after what matches `pattern` */
async function open(body: string) {
	const page = await browser!.newPage({ viewport: { width: 1280, height: 800 } });
	await page.setContent(`<!doctype html><html><body>${body}</body></html>`);
	const views = new PageViews();
	const { view } = await views.current(page);
	const inspect = async (pattern: RegExp) => {
		const at = view.search(pattern);
		const ref = at < 0 ? undefined : /\b(e\d+)\b/.exec(view.slice(at))?.[1];
		assert.ok(ref, `nothing matches ${pattern} in:\n${view}`);
		return inspectElement(page, await views.resolve(page, ref), ref);
	};
	return { page, views, view, inspect };
}

const close = (page: Page) => page.close();

test('locators: checked on the page, unique first, test id preferred', { skip }, async () => {
	const { page, inspect } = await open(
		`<button data-testid="buy-main">Buy</button><button>Buy</button>
		<label for="q">Search</label><input id="q" placeholder="Products">`
	);
	try {
		const buy = await inspect(/Buy" e1/);
		assert.equal(buy.tag, 'button');
		assert.equal(buy.role, 'button');
		assert.equal(buy.name, 'Buy');
		assert.deepEqual(buy.locators[0], { code: "page.getByTestId('buy-main')", count: 1, index: 0 });
		// The role and name match both buttons: listed with its index, after the unique ones
		const byRole = buy.locators.find((l) => l.code.startsWith('page.getByRole'));
		assert.deepEqual(byRole, {
			code: "page.getByRole('button', { name: 'Buy', exact: true })",
			count: 2,
			index: 0
		});
		assert.ok(buy.locators.indexOf(byRole!) > 0);
		const field = await inspect(/textbox "Search"/);
		const codes = field.locators.map((l) => l.code);
		assert.ok(codes.includes("page.getByLabel('Search', { exact: true })"), codes.join('\n'));
		assert.ok(codes.includes("page.getByPlaceholder('Products', { exact: true })"));
		assert.ok(codes.includes("page.locator('#q')"));
		assert.ok(field.locators.every((l) => l.count === 1));
	} finally {
		await close(page);
	}
});

test('classes: hashed and utility-looking ones are left out', { skip }, async () => {
	const { page, inspect } = await open(
		`<a href="/p/1" class="product-card css-1x2y3z mt-4 is-active sc-AxjAm8 md:flex col-xl-3">Printer</a>`
	);
	try {
		const link = await inspect(/Printer/);
		assert.deepEqual(link.classes, ['product-card']);
		assert.equal(link.attributes.href, '/p/1');
		assert.ok(link.locators.some((l) => l.code === "page.locator('a.product-card')"));
	} finally {
		await close(page);
	}
});

test('the repeated item around an element, to loop over', { skip }, async () => {
	const cards = ['One', 'Two', 'Three']
		.map((name) => `<li class="result"><h3>${name}</h3><button>Save ${name}</button></li>`)
		.join('');
	const { page, inspect } = await open(`<ul class="results">${cards}</ul>`);
	try {
		const save = await inspect(/Save Two/);
		assert.deepEqual(save.item, {
			code: "page.locator('li.result')",
			count: 3,
			index: 1,
			tag: 'li'
		});
	} finally {
		await close(page);
	}
});

test('secrets typed by the owner are redacted from attributes and names', { skip }, async () => {
	const { page, inspect } = await open(
		`<input type="password" aria-label="Password"><button title="x">Go</button>`
	);
	try {
		await page.locator('input').fill('hunter22');
		await page.evaluate(() => document.querySelector('button')!.setAttribute('title', 'hunter22'));
		const go = await inspect(/button "Go"/);
		assert.equal(go.attributes.title, '[redacted]');
	} finally {
		await close(page);
	}
});

test('unknown and old refs are STALE_REF', { skip }, async () => {
	const { page, views } = await open(`<button>Go</button>`);
	try {
		await assert.rejects(views.resolve(page, 'e99'), { code: 'STALE_REF' });
		await page.setContent('<p>Another page</p>');
		await views.current(page);
		await assert.rejects(views.resolve(page, 'e1'), { code: 'STALE_REF' });
	} finally {
		await close(page);
	}
});

test('code: chains as script code, quotes escaped', () => {
	assert.equal(
		codeOf([['getByRole', 'link', { name: "Rock 'n' roll", exact: true }]]),
		"page.getByRole('link', { name: 'Rock \\'n\\' roll', exact: true })"
	);
	assert.equal(
		codeOf([
			['locator', 'li.result'],
			['nth', 2]
		]),
		"page.locator('li.result').nth(2)"
	);
});
