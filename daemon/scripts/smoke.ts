/**
 * End-to-end smoke test against a running relay (+ optionally a connected daemon), the way an
 * MCP client like Claude uses it:
 *   1. sign in as the owner with the owner key (creates the owner on first run);
 *   2. OAuth: dynamic client registration, PKCE authorization through the consent page, token;
 *   3. MCP: initialize, tools/list, and (with a daemon) navigate + page view + a guarded click.
 *
 *   RELAY=http://localhost:5173 SETUP_TOKEN=… node scripts/smoke.ts
 *
 * It creates two machines in the relay ("Home", "Office"), starts a NATIVE daemon for "Home"
 * with its token (Xvfb on Linux), serves a fake checkout page itself, and checks machine
 * switching (the consent link, the Settings page). HOST_DIR: a build of relay/scripts/app-host
 * to also test the chat panel (MCP App). Drives a local Chrome (headless) for the owner's side.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { chromium } from 'patchright';

const FIXTURE_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Train checkout</title>
<style>body{font-family:sans-serif;margin:40px}button,input{font-size:18px;margin:6px;padding:8px}</style></head>
<body>
<h1>Your trip</h1>
<p>Paris → Rome, 9:00 — Train 9512 — <strong>€48.90</strong></p>
<form id="search" onsubmit="event.preventDefault();document.getElementById('out').textContent='Searched: '+this.q.value">
  <input name="q" placeholder="Search destination"><button type="submit">Search</button>
</form>
<form id="login" onsubmit="event.preventDefault()">
  <input name="user" placeholder="Email"><input type="password" name="pw" placeholder="Password">
</form>
<button id="pay" onclick="document.getElementById('out').textContent='PAID'">Pay €48.90</button>
<a href="#more" onclick="document.getElementById('out').textContent='Details opened'">Fare details</a>
<p id="out">No action yet</p>
</body></html>`;

const FEED_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Feed</title></head>
<body><h1>Feed</h1><ul id="list"></ul><button id="more">More</button>
<script>
let next = 1;
async function load() {
  const data = await (await fetch('/api/feed.json?page=' + next++)).json();
  for (const item of data.items) {
    const li = document.createElement('li');
    li.textContent = item.text;
    document.getElementById('list').appendChild(li);
  }
}
fetch('/api/oauth/token');
load();
document.getElementById('more').onclick = load;
</script></body></html>`;

/** The fixture page and (HOST_DIR) the MCP Apps test host, on a free local port */
const HOST_DIR = process.env.HOST_DIR ?? '';
const fixtureServer = createServer((request, response) => {
	const path = (request.url ?? '/').split('?')[0]!;
	if (path === '/checkout.html') {
		response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
		return response.end(FIXTURE_HTML);
	}
	// Plugins: a feed page that loads its items from a JSON API, like a social timeline
	if (path === '/feed.html') {
		response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
		return response.end(FEED_HTML);
	}
	if (path === '/api/feed.json') {
		const pageNumber =
			Number(new URL(request.url ?? '/', 'http://x').searchParams.get('page')) || 1;
		const items = [1, 2, 3].map((n) => ({
			id: `${pageNumber}-${n}`,
			text: `Post ${(pageNumber - 1) * 3 + n}`,
			quoted: n === 2 ? { text: `Quoted by post ${(pageNumber - 1) * 3 + n}` } : null
		}));
		response.writeHead(200, { 'Content-Type': 'application/json' });
		return response.end(JSON.stringify({ page: pageNumber, items }));
	}
	if (path === '/api/oauth/token') {
		response.writeHead(200, { 'Content-Type': 'application/json' });
		return response.end(JSON.stringify({ access_token: 'SECRET-TOKEN' }));
	}
	if (HOST_DIR && path.startsWith('/host/')) {
		const file = resolve(HOST_DIR, `.${path.slice('/host'.length)}`);
		try {
			const types: Record<string, string> = {
				'.html': 'text/html',
				'.js': 'text/javascript',
				'.css': 'text/css'
			};
			const body = readFileSync(file);
			response.writeHead(200, {
				'Content-Type': types[extname(file)] ?? 'application/octet-stream'
			});
			return response.end(body);
		} catch {
			// falls through to 404
		}
	}
	response.writeHead(404).end();
});
await new Promise<void>((done) => fixtureServer.listen(0, '127.0.0.1', done));
const FIXTURE_ORIGIN = `http://127.0.0.1:${(fixtureServer.address() as AddressInfo).port}`;
process.env.FIXTURE ??= `${FIXTURE_ORIGIN}/checkout.html`;
if (HOST_DIR) process.env.HOST_URL ??= `${FIXTURE_ORIGIN}/host/index.html`;

const RELAY = (process.env.RELAY ?? 'http://localhost:5173').replace(/\/$/, '');
const KEY = process.env.SETUP_TOKEN ?? '';
const CALLBACK = 'http://127.0.0.1:9/callback';
const SHOTS = process.env.SHOTS ?? '';

const b64url = (buffer: Buffer) => buffer.toString('base64url');
const step = (text: string) => console.log(`• ${text}`);

function assert(condition: unknown, message: string): asserts condition {
	if (!condition) throw new Error(`FAILED: ${message}`);
}

const browser = await chromium.launch({
	executablePath: process.env.BROWSER_PATH ?? '/opt/google/chrome/chrome',
	headless: true
});
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await context.newPage();
page.setDefaultTimeout(90_000);

// 1. Owner sign-in (setup on first run, owner key afterwards)
await page.goto(`${RELAY}/login`);
await page.waitForLoadState('networkidle');
const onSetup = page.url().includes('/setup');
step(onSetup ? 'setup page (no owner yet)' : 'login page');
if (!onSetup) await page.locator('summary').click();
await page.locator('input[type=password]').fill(KEY);
await page.locator('button[type=submit]').click();
await page.waitForURL(
	(url) => !url.pathname.startsWith('/setup') && !url.pathname.startsWith('/login'),
	{
		timeout: 30_000
	}
);
step(`signed in, now on ${new URL(page.url()).pathname}`);
if (SHOTS) await page.screenshot({ path: `${SHOTS}/settings.png` });

// 1b. Machines: two of them, a native daemon for the first
async function addMachine(name: string): Promise<string> {
	await page.goto(`${RELAY}/machines`);
	// A click before the page hydrates does nothing: click until the form shows up
	for (let attempt = 0; attempt < 20; attempt++) {
		if (await page.getByLabel('Name').isVisible()) break;
		await page.getByRole('button', { name: 'Add machine' }).click();
		await page.waitForTimeout(500);
	}
	await page.getByLabel('Name').fill(name);
	await page.getByRole('button', { name: 'Create and show its token' }).click();
	const env = await page.locator('[data-slot=token-reveal] pre').textContent();
	const token = /DAEMON_TOKEN=(hb_\S+)/.exec(env ?? '')?.[1];
	assert(token, `token shown once for ${name}`);
	return token;
}
const homeToken = await addMachine('Home');
await addMachine('Office');
if (SHOTS) await page.screenshot({ path: `${SHOTS}/machines.png`, fullPage: true });
step('machines "Home" and "Office" created, tokens shown once');

let daemon: ChildProcess | null = null;
const profile = mkdtempSync(join(tmpdir(), 'hb-smoke-profile-'));
if (process.env.START_DAEMON !== 'false') {
	daemon = spawn(process.execPath, ['src/main.ts'], {
		cwd: resolve(import.meta.dirname, '..'),
		env: {
			...process.env,
			RELAY_URL: RELAY,
			DAEMON_TOKEN: homeToken,
			PROFILE_DIR: profile,
			HOME_URL: 'about:blank'
		},
		stdio: ['ignore', 'inherit', 'inherit']
	});
	// Never leave a browser behind, whatever happens to the test
	process.on('exit', () => daemon?.kill('SIGTERM'));
	process.on('uncaughtException', (error) => {
		console.error(error);
		process.exit(1);
	});
	const started = Date.now();
	while ((await (await fetch(`${RELAY}/health`)).json()).daemonsOnline < 1) {
		assert(Date.now() - started < 180_000, 'the native daemon connects');
		await new Promise((done) => setTimeout(done, 1000));
	}
	step(`native daemon for "Home" online in ${Math.round((Date.now() - started) / 1000)} s`);
}

// 2. OAuth: discovery, DCR, PKCE through the consent page
const metadata = await (await fetch(`${RELAY}/.well-known/oauth-authorization-server`)).json();
const resource = await (await fetch(`${RELAY}/.well-known/oauth-protected-resource/mcp`)).json();
assert(
	resource.resource === `${RELAY}/mcp`,
	`protected resource is ${RELAY}/mcp (${resource.resource})`
);
step('discovery documents ok');

const registration = await (
	await fetch(metadata.registration_endpoint, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({
			client_name: 'Smoke test',
			redirect_uris: [CALLBACK],
			token_endpoint_auth_method: 'none',
			grant_types: ['authorization_code', 'refresh_token'],
			response_types: ['code']
		})
	})
).json();
assert(registration.client_id, `client registered (${JSON.stringify(registration).slice(0, 200)})`);
step('client registered');

const verifier = b64url(randomBytes(32));
const authorize = new URL(metadata.authorization_endpoint);
authorize.search = new URLSearchParams({
	response_type: 'code',
	client_id: registration.client_id,
	redirect_uri: CALLBACK,
	scope: 'openid profile email offline_access',
	state: b64url(randomBytes(8)),
	code_challenge: b64url(createHash('sha256').update(verifier).digest()),
	code_challenge_method: 'S256',
	resource: `${RELAY}/mcp`
}).toString();

let callbackUrl = '';
await context.route('http://127.0.0.1:9/**', (route) => {
	callbackUrl = route.request().url();
	return route.fulfill({ status: 200, body: 'ok' });
});
await page.goto(authorize.toString());
await page.waitForURL(/\/consent/, { timeout: 30_000 });
if (SHOTS) await page.screenshot({ path: `${SHOTS}/consent.png` });
// Clicks before hydration do nothing: click again until the redirect happens
for (let i = 0; i < 60 && !callbackUrl; i++) {
	if (i % 8 === 0) await page.getByRole('button', { name: 'Allow access' }).click();
	await page.waitForTimeout(250);
}
const code = new URL(callbackUrl).searchParams.get('code');
assert(code, `authorization code (${callbackUrl})`);
step('consent given, code received');

const token = await (
	await fetch(metadata.token_endpoint, {
		method: 'POST',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({
			grant_type: 'authorization_code',
			code,
			redirect_uri: CALLBACK,
			client_id: registration.client_id,
			code_verifier: verifier,
			resource: `${RELAY}/mcp`
		})
	})
).json();
assert(token.access_token, `access token (${JSON.stringify(token).slice(0, 200)})`);
step('access token issued');

// 3. MCP over Streamable HTTP (2025-11-25, stateless)
let nextId = 1;
async function rpc(method: string, params: unknown = {}) {
	const response = await fetch(`${RELAY}/mcp`, {
		method: 'POST',
		headers: {
			Authorization: `Bearer ${token.access_token}`,
			'Content-Type': 'application/json',
			Accept: 'application/json, text/event-stream',
			'MCP-Protocol-Version': '2025-11-25'
		},
		body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params })
	});
	const body = await response.text();
	const json = body.trimStart().startsWith('{')
		? JSON.parse(body)
		: JSON.parse(
				body
					.split('\n')
					.filter((line) => line.startsWith('data:'))
					.at(-1)!
					.slice(5)
			);
	if (json.error) throw new Error(`${method}: ${JSON.stringify(json.error)}`);
	return json.result;
}
const callText = async (name: string, args: Record<string, unknown> = {}) => {
	const result = await rpc('tools/call', { name, arguments: args });
	return {
		isError: Boolean(result.isError),
		text: result.content.map((item: { text?: string }) => item.text ?? '[image]').join('\n')
	};
};

const init = await rpc('initialize', {
	protocolVersion: '2025-11-25',
	capabilities: {},
	clientInfo: { name: 'smoke', version: '0' }
});
step(`initialize: ${init.serverInfo.name} ${init.serverInfo.version}`);
const tools = await rpc('tools/list');
const names = tools.tools.map((tool: { name: string }) => tool.name);
step(`tools: ${names.join(', ')}`);
assert(
	names.includes('browser_navigate') && names.includes('browser_approval'),
	'browser tools listed'
);
const live = tools.tools.find((tool: { name: string }) => tool.name === 'browser_live');
assert(
	/^ui:\/\/homebrowser\/live-[0-9a-f]{12}\.html$/.test(live?._meta?.ui?.resourceUri ?? ''),
	'live tool links the MCP App'
);
const LIVE_URI: string = live._meta.ui.resourceUri;
const resource2 = await rpc('resources/read', { uri: LIVE_URI });
assert(resource2.contents[0].mimeType === 'text/html;profile=mcp-app', 'MCP App resource served');
step(`MCP App resource: ${Math.round(resource2.contents[0].text.length / 1024)} KB`);

const status = await (await fetch(`${RELAY}/health`)).json();
if (status.daemonsOnline < 1) {
	step('daemon offline: skipping browser steps');
} else {
	const fixture = `data:text/html,${encodeURIComponent(
		'<title>Checkout</title><h1>Your trip</h1><p>Paris → Rome 9:00</p><form><input name=q placeholder=Search><button type=button>Search</button><button type=button>Pay €48.90</button><input type=password name=pw></form>'
	)}`;
	const opened = await callText('browser_navigate', { url: 'https://example.com' });
	assert(
		opened.text.includes('Example Domain'),
		`navigate shows the page: ${opened.text.slice(0, 300)}`
	);
	assert(opened.text.startsWith('Machine: Home (home)'), 'every result names the active machine');
	step('navigate example.com: page view ok, result names machine Home');

	// data: URLs are refused by the guard: serve the fixture from example.com's tab via typing
	const refused = await callText('browser_navigate', { url: fixture });
	assert(refused.isError, 'data: URL refused');
	step('guard refused a data: URL');

	const found = await callText('browser_read', { find: 'example domain' });
	assert(found.text.includes('Example Domain'), `find returns matching lines: ${found.text}`);
	const past = await callText('browser_read', { page: 2 });
	assert(past.text.includes('Nothing more'), `a short page has one chunk: ${past.text}`);
	step('read ok (find, and no second chunk on a short page)');

	const shot = await rpc('tools/call', { name: 'browser_screenshot', arguments: {} });
	const image = shot.content.find((item: { type: string }) => item.type === 'image');
	assert(image, 'screenshot is an image');
	step(`screenshot ok (${Math.round(image.data.length / 1024)} KB base64)`);

	const linkRef = /\b(e\d+)\]/.exec(opened.text)?.[1];
	if (linkRef) {
		const inspected = await callText('browser_inspect', { ref: linkRef });
		assert(
			!inspected.isError && /\(unique\)/.test(inspected.text),
			`inspect gives a unique locator: ${inspected.text}`
		);
		const stale = await callText('browser_inspect', { ref: 'e99999' });
		assert(stale.isError && /not on the page/.test(stale.text), 'inspect: unknown ref is stale');
		step('inspect ok (a unique locator, stale ref refused)');
	}

	const tabs = await callText('browser_tabs', { action: 'list' });
	step(`tabs: ${tabs.text.split('\n').slice(0, 3).join(' | ')}`);

	const FIXTURE = process.env.FIXTURE;
	if (FIXTURE) await guardFlows(FIXTURE);
	if (FIXTURE && names.includes('script_run')) await pluginFlows(new URL(FIXTURE).origin);
	else step('no script runner on the relay: skipping plugins');
	if (FIXTURE) await touchKeyboardFlows(FIXTURE);
	await machineFlows();
}

/**
 * The MCP App in a sandboxed iframe driven by the official AppBridge (scripts/app-host). The
 * host page calls /mcp from the browser, so the test proxies those calls (real hosts call the
 * server from their backend).
 */
async function panelFlows(hostUrl: string) {
	const hostPage = await context.newPage();
	hostPage.setDefaultTimeout(90_000);
	hostPage.on('console', (message) =>
		console.log(`  [host console] ${message.text().slice(0, 300)}`)
	);
	hostPage.on('pageerror', (error) => console.log(`  [host error] ${error.message.slice(0, 300)}`));
	await hostPage.route(`${RELAY}/mcp`, async (route) => {
		const cors = {
			'Access-Control-Allow-Origin': '*',
			'Access-Control-Allow-Headers': '*',
			'Access-Control-Allow-Methods': 'POST, OPTIONS'
		};
		if (route.request().method() === 'OPTIONS')
			return route.fulfill({ status: 204, headers: cors });
		const { origin: _origin, ...headers } = route.request().headers();
		const response = await route.fetch({ headers });
		return route.fulfill({ response, headers: { ...response.headers(), ...cors } });
	});
	await hostPage.goto(
		`${hostUrl}#relay=${encodeURIComponent(RELAY)}&token=${encodeURIComponent(token.access_token)}&tool=browser_live&resource=${encodeURIComponent(LIVE_URI)}`
	);
	await hostPage.waitForFunction(
		() => (window as unknown as { hostReady?: boolean }).hostReady === true
	);
	const panel = hostPage.frameLocator('#app');
	await panel.getByText('Home · live').waitFor();
	const started = Date.now();
	await panel.locator('[title^="Connected"]').waitFor();
	step(`panel got the live state in ${Date.now() - started} ms`);
	await hostPage.waitForTimeout(2000);
	if (SHOTS) await hostPage.screenshot({ path: `${SHOTS}/panel.png` });
	step('MCP App panel: handshake, app-only live_session, WebSocket from the sandboxed iframe');

	if (process.env.FIXTURE) {
		// The owner typed in the live view a few seconds ago: the agent waits out that window
		await new Promise((done) => setTimeout(done, 9000));
		const opened = await callText('browser_navigate', { url: process.env.FIXTURE });
		const pay = await callText('browser_click', {
			ref: refOf(opened.text, /button "Pay €48\.90"/),
			intent: 'Pay the ticket from the chat'
		});
		const approvalId = /Approval id: ([\w-]+)/.exec(pay.text)?.[1];
		assert(approvalId, 'approval requested');
		const waiting = callText('browser_approval', { approvalId });
		await panel.getByRole('button', { name: 'Approve' }).click();
		if (SHOTS) await hostPage.screenshot({ path: `${SHOTS}/panel-approved.png` });
		const outcome = await waiting;
		assert(
			outcome.text.includes('Approved by the owner and done'),
			`approved in chat: ${outcome.text.slice(0, 300)}`
		);
		step('approval given inside the chat panel ran the action');
	}
	await hostPage.close();
}

/** The ref of the first element of the page view (`[… e12]`) that matches `pattern` */
function refOf(view: string, pattern: RegExp): string {
	const items = view.match(/\[[^[\]]*? (?:f\d+)?e\d+\b[^[\]]*\]/g) ?? [];
	const item = items.find((candidate) => pattern.test(candidate));
	const ref = item && / ((?:f\d+)?e\d+)\b/.exec(item)?.[1];
	assert(ref, `ref for ${pattern} in:\n${view.slice(0, 1500)}`);
	return ref;
}

/** A checkout page (FIXTURE=http://…/checkout.html): the guard, approvals, handoff, human input */
async function guardFlows(fixture: string) {
	const opened = await callText('browser_navigate', { url: fixture });
	assert(opened.text.includes('Your trip'), `fixture opened: ${opened.text.slice(0, 300)}`);
	step('fixture checkout page opened');

	// Ordinary actions run
	const typed = await callText('browser_type', {
		ref: refOf(opened.text, /textbox "Search destination"/),
		text: 'Rome',
		submit: true
	});
	assert(
		!typed.isError && typed.text.includes('Searched: Rome'),
		`typing + Enter in a search form runs: ${typed.text.slice(0, 400)}`
	);
	step('type + submit in a search form ran');
	const details = await callText('browser_click', {
		ref: refOf(typed.text, /^\[Fare details /)
	});
	assert(details.text.includes('Details opened'), 'harmless link click runs');
	step('harmless click ran without approval');

	// Secrets are the human's
	const password = await callText('browser_type', {
		ref: refOf(details.text, /password "Password"/),
		text: 'hunter2'
	});
	assert(
		password.isError && /Passwords are typed by the owner/.test(password.text),
		`password refused: ${password.text}`
	);
	step('typing a password is blocked (handoff required)');

	// Paying needs the owner's approval, given on the relay site
	const pay = await callText('browser_click', {
		ref: refOf(details.text, /button "Pay €48\.90"/),
		intent: 'Pay the train ticket, €48.90'
	});
	const approvalId = /Approval id: ([\w-]+)/.exec(pay.text)?.[1];
	assert(approvalId, `the pay click waits for approval: ${pay.text}`);
	step(`pay click stopped by the guard (approval ${approvalId.slice(0, 8)}…)`);
	const stillPending = await callText('browser_read');
	assert(!stillPending.text.includes('PAID'), 'nothing was paid before the approval');

	const waiting = callText('browser_approval', { approvalId });
	await page.goto(`${RELAY}/approvals/${approvalId}`);
	await page.getByRole('button', { name: 'Approve' }).waitFor();
	if (SHOTS) await page.screenshot({ path: `${SHOTS}/approval.png`, fullPage: true });
	await page.getByRole('button', { name: 'Approve' }).click();
	const outcome = await waiting;
	assert(
		outcome.text.includes('Approved by the owner and done') && outcome.text.includes('PAID'),
		`approved action ran: ${outcome.text.slice(0, 400)}`
	);
	step('owner approved on the site → the parked action ran, agent got the new page');

	// A second approval, rejected: the agent is told not to retry
	await callText('browser_navigate', { history: 'reload' });
	const again = await callText('browser_snapshot');
	const pay2 = await callText('browser_click', { ref: refOf(again.text, /button "Pay €48\.90"/) });
	const secondId = /Approval id: ([\w-]+)/.exec(pay2.text)?.[1]!;
	const waiting2 = callText('browser_approval', { approvalId: secondId });
	await page.goto(`${RELAY}/approvals/${secondId}`);
	await page.getByRole('button', { name: 'Reject' }).click();
	const rejected = await waiting2;
	assert(rejected.text.includes('rejected'), `rejection reported: ${rejected.text}`);
	const after = await callText('browser_read');
	assert(!after.text.includes('PAID'), 'a rejected action never runs');
	step('rejected approval: the action never ran');

	// Handoff: the owner logs in from the live view, typing with the real keyboard, then hands back
	const handoff = callText('browser_handoff', { reason: 'Log in with your password' });
	await page.goto(`${RELAY}/m/home/live`);
	await page.getByText('Your turn: Log in with your password').waitFor();
	const blocked = await callText('browser_click', {
		ref: refOf(again.text, /^\[Fare details /)
	});
	assert(
		blocked.isError && blocked.text.includes('handoff'),
		'agent actions wait during a handoff'
	);
	// Click the password field on the live canvas (its position from the page's own layout)
	const canvas = page.locator('canvas');
	await canvas.waitFor();
	await page.waitForTimeout(1500);
	const box = (await canvas.boundingBox())!;
	// Fixture layout (CSS px of the 1280-wide viewport): Email field ~ (200, 212), Password ~ (450, 212)
	const scale = Math.min(box.width / 1280, box.height / 800);
	const left = box.x + (box.width - 1280 * scale) / 2;
	const top = box.y + (box.height - 800 * scale) / 2;
	await page.mouse.click(left + 200 * scale, top + 212 * scale);
	await page.keyboard.type('human@example.com', { delay: 30 });
	await page.mouse.click(left + 450 * scale, top + 212 * scale);
	await page.keyboard.type('secret-typed-by-human', { delay: 30 });
	await page.waitForTimeout(1500);
	if (SHOTS) await page.screenshot({ path: `${SHOTS}/handoff.png` });
	await page.getByRole('button', { name: 'Done, give control back' }).click();
	const handedBack = await handoff;
	assert(handedBack.text.includes('handed control back'), `handoff closed: ${handedBack.text}`);
	step('handoff: agent blocked meanwhile, owner typed in the live view, control handed back');
	const filled = await callText('browser_snapshot');
	assert(
		filled.text.includes('human@example.com'),
		`the owner's typing reached the page: ${filled.text.slice(0, 800)}`
	);
	step('real keyboard input from the live view reached the page (email field)');
	assert(!filled.text.includes('secret-typed-by-human'), 'the password never reaches the agent');
	step('the typed password is not in the page view the agent sees');
}

/**
 * Plugins: scripts with a Playwright-style page run in the runner's sandbox; every call reaches
 * the daemon as one operation (guard, redaction, hosts). Saved as plugins, found and run by name.
 */
async function pluginFlows(origin: string) {
	const host = new URL(origin).hostname;
	// The owner typed in the live view moments ago: scripts act only after that window
	await new Promise((done) => setTimeout(done, 9000));
	const feedScript = [
		`await page.goto('${origin}/feed.html');`,
		"const first = await page.waitForResponse('**/api/feed.json*');",
		'const data = await first.json();',
		"await page.getByRole('button', { name: 'More' }).click();",
		"const second = await page.waitForResponse((r) => r.url().includes('page=2'));",
		'const more = await second.json();',
		"const texts = await page.getByRole('listitem').allInnerTexts();",
		'return { items: [...data.items, ...more.items].slice(0, input.count), texts, title: await page.title(), url: page.url() };'
	].join('\n');

	const ran = await callText('script_run', {
		code: feedScript,
		hosts: [host],
		input: { count: 5 }
	});
	assert(!ran.isError, `script_run: ${ran.text.slice(0, 1500)}`);
	const result = JSON.parse(/--- Result[^\n]*\n([\s\S]*?)\n--- End of result/.exec(ran.text)![1]!);
	assert(
		result.items.length === 5 && result.items[4].text === 'Post 5' && result.texts.length === 6,
		`JSON intercepted from two responses and DOM read: ${JSON.stringify(result)}`
	);
	assert(result.title === 'Feed' && result.url.endsWith('/feed.html'), 'title and url()');
	step('script_run: goto, waitForResponse (glob and predicate) + json(), click, allInnerTexts');

	const authHidden = await callText('script_run', {
		code: [
			`await page.goto('${origin}/feed.html');`,
			"await page.waitForResponse('**/api/feed.json*');",
			'const seen = (await page.responses()).map((r) => r.url);',
			"try { await page.waitForResponse('**/oauth/**', { timeout: 2000 }); return 'leaked'; }",
			'catch { return { hidden: true, seen }; }'
		].join('\n'),
		hosts: [host]
	});
	assert(
		authHidden.text.includes('"hidden": true') &&
			authHidden.text.includes('/api/feed.json?page=1') &&
			!authHidden.text.includes('oauth'),
		`auth endpoints never recorded, responses() lists the API calls: ${authHidden.text}`
	);
	step('page.responses() lists the API calls; sign-in/token endpoints are never visible');

	const typeError = await callText('script_run', {
		code: "const n: number = 'x';\nawait page.evaluate(() => 1);",
		hosts: [host]
	});
	assert(
		typeError.isError && /script\.ts:1:/.test(typeError.text) && /evaluate/.test(typeError.text),
		`type errors with the author's line numbers: ${typeError.text}`
	);
	step("type errors come back with the script's own line numbers (no evaluate in the API)");

	const outside = await callText('script_run', {
		code: "await page.goto('https://example.com');",
		hosts: [host]
	});
	assert(
		outside.isError && /not one of the script's hosts/.test(outside.text),
		`navigation limited to the declared hosts: ${outside.text}`
	);
	step('navigation outside the declared hosts is refused by the daemon');

	const feedPlugin = {
		name: 'fixture.feed',
		title: 'Latest posts of the fixture feed',
		description: 'Reads the feed through its JSON API; count = how many posts.',
		hosts: [host],
		inputSchema: {
			type: 'object',
			properties: { count: { type: 'integer', minimum: 1, maximum: 6, default: 3 } }
		},
		outputSchema: {
			type: 'object',
			required: ['items'],
			properties: {
				items: {
					type: 'array',
					items: {
						type: 'object',
						properties: {
							id: { type: 'string' },
							text: { type: 'string' },
							quoted: {
								anyOf: [
									{ type: 'object', properties: { text: { type: 'string' } } },
									{ type: 'null' }
								]
							}
						}
					}
				},
				texts: { type: 'array', items: { type: 'string' } },
				title: { type: 'string' },
				url: { type: 'string' }
			}
		},
		code: feedScript
	};
	// A view that does not match the output schema is refused, saying where and why
	const misfit = await callText('plugin_save', {
		...feedPlugin,
		view: { type: 'List', items: '$.posts', item: { type: 'Text', value: '$.body' } }
	});
	assert(
		misfit.isError &&
			misfit.text.includes(
				'view.items: $.posts is not in the output schema (fields of $: items, texts, title, url).'
			),
		`a misaligned view is refused with a clear error: ${misfit.text}`
	);
	step('a view not matching the output schema is refused, naming the path and the fields');
	const saved = await callText('plugin_save', {
		...feedPlugin,
		view: {
			type: 'Stack',
			children: [
				{ type: 'Header', title: '$.title', subtitle: '$.url', link: '$.url' },
				{
					type: 'List',
					items: '$.items',
					item: {
						type: 'Card',
						children: [
							{ type: 'Text', value: '$.text', tone: 'strong' },
							{
								type: 'With',
								value: '$.quoted',
								child: {
									type: 'Card',
									variant: 'inset',
									children: [{ type: 'Text', value: '$.text' }]
								}
							},
							{ type: 'Badge', value: 'id {$.id}' }
						]
					}
				}
			]
		}
	});
	assert(saved.text.includes('Saved fixture.feed v1 (new plugin)'), `plugin saved: ${saved.text}`);
	const found = await callText('plugin_search', { query: 'feed' });
	assert(found.text.includes('fixture.feed [draft v1'), `plugin found: ${found.text}`);
	const described = await callText('plugin_describe', { name: 'fixture.feed' });
	assert(described.text.includes('Input type: { count?: number }'), `described: ${described.text}`);
	const badInput = await callText('plugin_run', { name: 'fixture.feed', input: { count: 99 } });
	assert(badInput.isError && badInput.text.includes('schema'), `input validated: ${badInput.text}`);
	const viaPlugin = await callText('plugin_run', { name: 'fixture.feed', input: {} });
	const viaResult = JSON.parse(
		/--- Result[^\n]*\n([\s\S]*?)\n--- End of result/.exec(viaPlugin.text)?.[1] ?? 'null'
	);
	assert(
		!viaPlugin.isError && viaResult?.items.length === 3,
		`plugin_run with the schema default (3): ${viaPlugin.text.slice(0, 800)}`
	);
	const structured = await rpc('tools/call', {
		name: 'plugin_show',
		arguments: { name: 'fixture.feed' }
	});
	const panel = structured._meta?.['homebrowser/view'];
	assert(
		panel?.status === 'completed' &&
			panel.view?.type === 'Stack' &&
			panel.data?.items?.length === 3 &&
			structured.structuredContent === undefined,
		`plugin_run hands its view and data to the chat panel only (_meta): ${JSON.stringify(panel).slice(0, 300)}`
	);
	const toolList = (await rpc('tools/list')).tools as {
		name: string;
		_meta?: { ui?: { resourceUri?: string } };
	}[];
	assert(
		/^ui:\/\/homebrowser\/plugin-view-[0-9a-f]{12}\.html$/.test(
			toolList.find((tool) => tool.name === 'plugin_show')?._meta?.ui?.resourceUri ?? ''
		) && !toolList.find((tool) => tool.name === 'plugin_run')?._meta?.ui,
		'plugin_show links the plugin view panel, plugin_run (headless) does not'
	);
	const headless = await rpc('tools/call', {
		name: 'plugin_run',
		arguments: { name: 'fixture.feed' }
	});
	assert(
		!headless._meta?.['homebrowser/view'] && headless.structuredContent === undefined,
		'plugin_run (headless) sends no panel payload'
	);
	const kept = { ...viaResult, items: viaResult.items.slice(0, 1) };
	const presented = await rpc('tools/call', {
		name: 'plugin_present',
		arguments: { plugin: 'fixture.feed', data: kept, title: 'One kept' }
	});
	const shown = presented._meta?.['homebrowser/view'];
	assert(
		shown?.byAgent === true &&
			shown.view?.type === 'Stack' &&
			shown.data?.items?.length === 1 &&
			shown.plugin.title === 'One kept',
		`plugin_present draws prepared data with the plugin's view: ${JSON.stringify(presented).slice(0, 300)}`
	);
	const ownView = await callText('plugin_present', {
		data: { rows: [{ id: 'a', score: 3 }] },
		view: { type: 'Table', rows: '$.rows', columns: [{ label: 'Year', value: '$.year' }] }
	});
	assert(
		ownView.isError && ownView.text.includes('$.year is not in data'),
		`plugin_present checks a free view against the data: ${ownView.text.slice(0, 300)}`
	);
	step(
		'plugin_save → plugin_search → plugin_describe → plugin_run / plugin_show / plugin_present (input validated, defaults)'
	);
	if (process.env.HOST_URL) await pluginViewFlows(process.env.HOST_URL);

	// Agents learn about saved plugins up front (instructions) and when they open the site
	const again = await rpc('initialize', {
		protocolVersion: '2025-11-25',
		capabilities: {},
		clientInfo: { name: 'smoke', version: '0' }
	});
	assert(
		/0\. Before browsing a site/.test(again.instructions) &&
			again.instructions.includes(`- fixture.feed (${host}): Latest posts of the fixture feed`),
		`instructions list the saved plugins: ${again.instructions.slice(-600)}`
	);
	const opened = await callText('browser_navigate', { url: `${origin}/feed.html` });
	assert(
		opened.text.includes(`Saved plugins for ${host}: fixture.feed`),
		`opening the site points to its plugin: ${opened.text.slice(-400)}`
	);
	step('instructions list saved plugins; opening their site suggests plugin_run');

	// The guard still decides inside scripts: paying pauses the run until the owner approves
	const payScript = [
		`await page.goto('${origin}/checkout.html');`,
		"await page.getByRole('button', { name: 'Pay €48.90' }).click();",
		"return await page.locator('#out').innerText();"
	].join('\n');
	const paused = await callText('script_run', { code: payScript, hosts: [host] });
	const executionId = /Execution id: ([\w-]+)/.exec(paused.text)?.[1];
	assert(executionId && paused.text.includes('Paused'), `pay paused the script: ${paused.text}`);
	step('a script clicking "Pay" pauses for the owner (guard in the daemon)');
	const waiting = callText('script_resume', { executionId });
	await page.goto(`${RELAY}/approvals`);
	await page
		.getByRole('link', { name: /Pay €48\.90/ })
		.first()
		.click();
	await page.getByRole('button', { name: 'Approve' }).click();
	const resumed = await waiting;
	assert(resumed.text.includes('"PAID"'), `resumed after approval: ${resumed.text}`);
	step('owner approved → script_resume continued the run (no step repeated) → "PAID"');

	await page.goto(`${RELAY}/plugins`);
	await page.getByText('fixture.feed').waitFor();
	if (SHOTS) await page.screenshot({ path: `${SHOTS}/plugins.png` });
	await page.goto(`${RELAY}/plugins/fixture.feed`);
	await page.getByRole('button', { name: 'Activate v1' }).click();
	await page.getByText('Runs with plugin_run').waitFor();
	if (SHOTS) await page.screenshot({ path: `${SHOTS}/plugin.png`, fullPage: true });
	const active = await callText('plugin_search', { query: 'feed' });
	assert(active.text.includes('fixture.feed [active v1]'), `activated on the site: ${active.text}`);
	step('owner activated v1 on the relay site');
}

/** The plugin result panel (MCP App) in the test host: the view drawn from the real result */
async function pluginViewFlows(hostUrl: string) {
	const VIEW_URI: string = (
		(await rpc('tools/list')).tools as { name: string; _meta: { ui: { resourceUri: string } } }[]
	).find((tool) => tool.name === 'plugin_show')!._meta.ui.resourceUri;
	const hostPage = await context.newPage();
	hostPage.setDefaultTimeout(90_000);
	await hostPage.route(`${RELAY}/mcp`, async (route) => {
		const cors = {
			'Access-Control-Allow-Origin': '*',
			'Access-Control-Allow-Headers': '*',
			'Access-Control-Allow-Methods': 'POST, OPTIONS'
		};
		if (route.request().method() === 'OPTIONS')
			return route.fulfill({ status: 204, headers: cors });
		const { origin: _origin, ...headers } = route.request().headers();
		const response = await route.fetch({ headers });
		return route.fulfill({ response, headers: { ...response.headers(), ...cors } });
	});
	const args = encodeURIComponent(JSON.stringify({ name: 'fixture.feed', input: { count: 3 } }));
	await hostPage.goto(
		`${hostUrl}#relay=${encodeURIComponent(RELAY)}&token=${encodeURIComponent(token.access_token)}&tool=plugin_show&resource=${encodeURIComponent(VIEW_URI)}&args=${args}`
	);
	const panel = hostPage.frameLocator('#app');
	await panel.getByText('Post 3').waitFor();
	await panel.getByText('Quoted by post 2').waitFor();
	assert(
		(await panel.locator('article').count()) === 4,
		'one card per post, plus one inset card for the only quoted post'
	);
	await panel.getByText('Latest posts of the fixture feed').first().waitFor();
	if (SHOTS) await hostPage.screenshot({ path: `${SHOTS}/plugin-view.png`, fullPage: true });
	step('plugin view panel: the result drawn as cards in the chat (MCP App)');
	await hostPage.close();
}

// The chat panel (MCP App) in a test host, like Claude renders it
if (process.env.HOST_URL) await panelFlows(process.env.HOST_URL);

// The live page renders for the owner
await page.goto(`${RELAY}/m/home/live`);
await page.waitForTimeout(4000);
if (SHOTS) await page.screenshot({ path: `${SHOTS}/live.png` });
await page.goto(`${RELAY}/`);
await page.waitForTimeout(2000);
if (SHOTS) await page.screenshot({ path: `${SHOTS}/machines-after.png`, fullPage: true });
step('live and machines pages rendered');

await browser.close();
daemon?.kill('SIGTERM');
fixtureServer.close();
await new Promise((done) => setTimeout(done, 1500));
rmSync(profile, { recursive: true, force: true });
console.log('\nSMOKE OK');
process.exit(0);

/**
 * Phones open their keyboard only when a real field is focused during the tap: the live view
 * learns where the page's text fields are and focuses its hidden field on a tap there.
 */
async function touchKeyboardFlows(fixture: string) {
	await new Promise((done) => setTimeout(done, 9000)); // the owner's typing window from the handoff
	await callText('browser_navigate', { url: fixture });
	const phone = await browser.newContext({
		storageState: await context.storageState(),
		viewport: { width: 390, height: 844 },
		hasTouch: true,
		isMobile: true,
		deviceScaleFactor: 1
	});
	const mobile = await phone.newPage();
	mobile.setDefaultTimeout(90_000);
	await mobile.goto(`${RELAY}/m/home/live`);
	const canvas = mobile.locator('canvas');
	await canvas.waitFor();
	await mobile.waitForTimeout(4000); // first frame and the fields scan
	const box = (await canvas.boundingBox())!;
	const scale = Math.min(box.width / 1280, box.height / 800);
	const left = box.x + (box.width - 1280 * scale) / 2;
	const top = box.y + (box.height - 800 * scale) / 2;
	const keyboardOpen = () => mobile.evaluate(() => document.activeElement?.tagName === 'TEXTAREA');
	await mobile.touchscreen.tap(left + 200 * scale, top + 212 * scale); // the Email field
	assert(await keyboardOpen(), 'a tap on a remote text field focuses the hidden field (keyboard)');
	// The mouse events a phone emulates after the tap must not steal the focus (iOS closed the
	// keyboard right after opening it)
	await mobile.waitForTimeout(500);
	assert(await keyboardOpen(), 'the keyboard stays open after the tap');
	await mobile.keyboard.type('mobile@example.com');
	await mobile.waitForTimeout(1000);
	if (SHOTS) await mobile.screenshot({ path: `${SHOTS}/phone.png` });
	await mobile.touchscreen.tap(left + 900 * scale, top + 600 * scale); // empty page area
	assert(!(await keyboardOpen()), 'a tap elsewhere closes the keyboard');

	// Fit to the phone: the machine's browser lays the page out for a portrait screen
	const viewportOf = async () => {
		const shot = await callText('browser_screenshot');
		const match = /\((\d+)×(\d+) CSS px\)/.exec(shot.text);
		return match ? { width: Number(match[1]), height: Number(match[2]) } : null;
	};
	const initialSize = await viewportOf();
	step(`viewport before fitting: ${JSON.stringify(initialSize)}`);
	await mobile.getByRole('button', { name: 'Fit the page to my screen' }).click();
	await mobile.waitForTimeout(2500);
	const fittedSize = await viewportOf();
	assert(
		fittedSize && fittedSize.width <= 400 && fittedSize.height > fittedSize.width,
		`fitted portrait viewport: ${JSON.stringify(fittedSize)}`
	);

	// Two-finger pinch: zooms the view locally, the page does not change
	const cdp = await phone.newCDPSession(mobile);
	const cx = box.x + box.width / 2;
	const cy = box.y + box.height / 2;
	const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', spread: number) =>
		cdp.send('Input.dispatchTouchEvent', {
			type,
			touchPoints:
				type === 'touchEnd'
					? []
					: [
							{ x: cx - spread, y: cy, id: 1 },
							{ x: cx + spread, y: cy, id: 2 }
						]
		});
	await touch('touchStart', 20);
	for (const spread of [40, 60, 80, 100]) await touch('touchMove', spread);
	await touch('touchEnd', 0);
	const transform = await canvas.evaluate((element) => (element as HTMLElement).style.transform);
	assert(/scale\(([2-9]|[1-9]\.\d)/.test(transform), `pinch zooms the view: "${transform}"`);
	const unchanged = await viewportOf();
	assert(unchanged?.width === fittedSize.width, 'the pinch did not touch the page');
	// Pinching back out returns the view to 1×, and the phone's page itself never zoomed
	await touch('touchStart', 100);
	for (const spread of [80, 60, 40, 20, 10]) await touch('touchMove', spread);
	await touch('touchEnd', 0);
	const unzoomed = await canvas.evaluate((element) => (element as HTMLElement).style.transform);
	assert(unzoomed === '', `pinching out returns to 1×: "${unzoomed}"`);
	const pageScale = await mobile.evaluate(() => window.visualViewport?.scale ?? 1);
	assert(pageScale === 1, `the phone's page was not zoomed (${pageScale})`);

	// The fit outlives a dropped connection (a phone app switch, a reload): it is sent again
	await mobile.reload();
	await mobile.locator('canvas').waitFor();
	await mobile.waitForTimeout(3000);
	const refitted = await viewportOf();
	assert(
		refitted?.width === fittedSize.width && refitted.height === fittedSize.height,
		`fit re-applied after a reconnect: ${JSON.stringify(refitted)}`
	);
	await mobile.getByRole('button', { name: 'Back to the browser window size' }).waitFor();

	// Full screen (on iPhone: the view fills the screen, no Fullscreen API needed)
	await mobile.getByRole('button', { name: 'Full screen' }).click();
	const position = await mobile.evaluate(
		() => getComputedStyle(document.querySelector('[data-slot=live-view]')!).position
	);
	assert(position === 'fixed', `full screen fills the window (${position})`);
	if (SHOTS) await mobile.screenshot({ path: `${SHOTS}/phone-full.png` });
	await mobile.getByRole('button', { name: 'Exit full screen' }).click();

	await mobile.getByRole('button', { name: 'Back to the browser window size' }).click();
	await mobile.waitForTimeout(2500);
	const restored = await viewportOf();
	assert(
		restored?.width === initialSize?.width && restored?.height === initialSize?.height,
		`back to the window size: ${JSON.stringify(restored)} (was ${JSON.stringify(initialSize)})`
	);

	// Page zoom of the machine's browser (like Ctrl +/− there), then back to 100%
	await mobile.getByRole('button', { name: 'More controls' }).click();
	await mobile.getByRole('button', { name: 'Page zoom in' }).click();
	await mobile.waitForTimeout(2000);
	const zoomed = await viewportOf();
	assert(
		zoomed && initialSize && zoomed.width < initialSize.width,
		`page zoom in lays the page out narrower: ${JSON.stringify(zoomed)}`
	);
	await mobile.getByRole('button', { name: 'Reset page zoom' }).click();
	await mobile.waitForTimeout(2000);
	const unzoomedPage = await viewportOf();
	assert(
		unzoomedPage?.width === initialSize?.width,
		`page zoom back to 100%: ${JSON.stringify(unzoomedPage)}`
	);
	await phone.close();
	await new Promise((done) => setTimeout(done, 9000));
	const typed = await callText('browser_snapshot');
	assert(
		typed.text.includes('mobile@example.com'),
		`soft-keyboard text reached the page: ${typed.text.slice(0, 600)}`
	);
	step('phone: tap on a field opens the keyboard, typing reaches the page, tap outside closes it');
	step(
		'phone: fit to screen (portrait viewport, kept across a reconnect), local pinch zoom in and out, full screen, page zoom, back to window'
	);
}

/**
 * Machines: machine_list shows them, machine_switch changes the one
 * this client drives (approving the tool call is the confirmation: no extra round).
 */
async function machineFlows() {
	const listed = await callText('machine_list');
	assert(
		listed.text.includes('Active machine: Home (home)') &&
			/Office \(office\): offline/.test(listed.text),
		`machine_list: ${listed.text}`
	);
	step('machine_list: Home active and online, Office offline');

	const switched = await callText('machine_switch', { machine: 'office' });
	assert(
		switched.text.includes('Switched to Office (office) (offline right now)'),
		`switch: ${switched.text}`
	);
	const offline = await callText('browser_snapshot');
	assert(
		offline.isError && offline.text.startsWith('Machine: Office') && /offline/i.test(offline.text),
		`tools now drive Office: ${offline.text}`
	);
	step('machine_switch to Office: tools now drive it (offline)');

	const back = await callText('machine_switch', { machine: 'home' });
	assert(back.text.includes('Switched to Home (home).'), `back: ${back.text}`);
	const list = await callText('machine_list');
	assert(list.text.includes('Active machine: Home (home)'), `back on Home: ${list.text}`);
	step('machine_switch back to Home');
}
