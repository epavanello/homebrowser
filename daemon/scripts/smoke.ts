/**
 * End-to-end smoke test against a running relay (+ optionally a connected daemon), the way an
 * MCP client like Claude uses it:
 *   1. sign in as the owner with the owner key (creates the owner on first run);
 *   2. OAuth: dynamic client registration, PKCE authorization through the consent page, token;
 *   3. MCP: initialize, tools/list, and (with a daemon) navigate + snapshot + a guarded click.
 *
 *   RELAY=http://localhost:5173 SETUP_TOKEN=… BROWSER_PATH=/opt/google/chrome/chrome \
 *     node scripts/smoke.ts
 *
 * Drives a local Chrome (headless) for the browser steps; prints what it checked.
 */
import { createHash, randomBytes } from 'node:crypto';
import { chromium } from 'patchright';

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
await page.getByRole('button', { name: 'Allow access' }).click();
for (let i = 0; i < 60 && !callbackUrl; i++) await page.waitForTimeout(250);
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
	live?._meta?.ui?.resourceUri === 'ui://homebrowser/live.html',
	'live tool links the MCP App'
);
const resource2 = await rpc('resources/read', { uri: 'ui://homebrowser/live.html' });
assert(resource2.contents[0].mimeType === 'text/html;profile=mcp-app', 'MCP App resource served');
step(`MCP App resource: ${Math.round(resource2.contents[0].text.length / 1024)} KB`);

const status = await (await fetch(`${RELAY}/health`)).json();
if (status.daemon !== 'online') {
	step('daemon offline: skipping browser steps');
} else {
	const fixture = `data:text/html,${encodeURIComponent(
		'<title>Checkout</title><h1>Your trip</h1><p>Roma → Milano 9:00</p><form><input name=q placeholder=Search><button type=button>Cerca</button><button type=button>Paga 48,90 €</button><input type=password name=pw></form>'
	)}`;
	const opened = await callText('browser_navigate', { url: 'https://example.com' });
	assert(
		opened.text.includes('Example Domain'),
		`navigate shows the page: ${opened.text.slice(0, 300)}`
	);
	step('navigate example.com: snapshot ok');

	// data: URLs are refused by the guard: serve the fixture from example.com's tab via typing
	const refused = await callText('browser_navigate', { url: fixture });
	assert(refused.isError, 'data: URL refused');
	step('guard refused a data: URL');

	const read = await callText('browser_read');
	assert(read.text.includes('Example Domain'), 'read returns page text');
	step('read ok');

	const shot = await rpc('tools/call', { name: 'browser_screenshot', arguments: {} });
	assert(shot.content[0].type === 'image', 'screenshot is an image');
	step(`screenshot ok (${Math.round(shot.content[0].data.length / 1024)} KB base64)`);

	const tabs = await callText('browser_tabs', { action: 'list' });
	step(`tabs: ${tabs.text.split('\n').slice(0, 3).join(' | ')}`);

	const FIXTURE = process.env.FIXTURE;
	if (FIXTURE) await guardFlows(FIXTURE);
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
		`${hostUrl}#relay=${encodeURIComponent(RELAY)}&token=${encodeURIComponent(token.access_token)}&tool=browser_live`
	);
	await hostPage.waitForFunction(
		() => (window as unknown as { hostReady?: boolean }).hostReady === true
	);
	const panel = hostPage.frameLocator('#app');
	await panel.getByText('Home browser · live').waitFor();
	const started = Date.now();
	await panel.locator('[title^="Connected"]').waitFor();
	step(`panel got the live state in ${Date.now() - started} ms`);
	await hostPage.waitForTimeout(2000);
	if (SHOTS) await hostPage.screenshot({ path: `${SHOTS}/panel.png` });
	step('MCP App panel: handshake, app-only live_session, WebSocket from the sandboxed iframe');

	if (process.env.FIXTURE) {
		const opened = await callText('browser_navigate', { url: process.env.FIXTURE });
		const pay = await callText('browser_click', {
			ref: refOf(opened.text, /button "Paga 48,90 €"/),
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

/** The ref on the first snapshot line that matches `pattern` */
function refOf(snapshot: string, pattern: RegExp): string {
	const line = snapshot.split('\n').find((candidate) => pattern.test(candidate));
	const ref = line && /\[ref=((?:f\d+)?e\d+)\]/.exec(line)?.[1];
	assert(ref, `ref for ${pattern} in:\n${snapshot.slice(0, 1500)}`);
	return ref;
}

/** A checkout page (FIXTURE=http://…/checkout.html): the guard, approvals, handoff, human input */
async function guardFlows(fixture: string) {
	const opened = await callText('browser_navigate', { url: fixture });
	assert(opened.text.includes('Il tuo viaggio'), `fixture opened: ${opened.text.slice(0, 300)}`);
	step('fixture checkout page opened');

	// Ordinary actions run
	const typed = await callText('browser_type', {
		ref: refOf(opened.text, /textbox "Cerca destinazione"/),
		text: 'Milano',
		submit: true
	});
	assert(
		!typed.isError && typed.text.includes('Cercato: Milano'),
		`typing + Enter in a search form runs: ${typed.text.slice(0, 400)}`
	);
	step('type + submit in a search form ran');
	const details = await callText('browser_click', {
		ref: refOf(typed.text, /link "Dettagli tariffa"/)
	});
	assert(details.text.includes('Dettagli aperti'), 'harmless link click runs');
	step('harmless click ran without approval');

	// Secrets are the human's
	const password = await callText('browser_type', {
		ref: refOf(details.text, /textbox "Password"/),
		text: 'hunter2'
	});
	assert(
		password.isError && /Passwords are typed by the owner/.test(password.text),
		`password refused: ${password.text}`
	);
	step('typing a password is blocked (handoff required)');

	// Paying needs the owner's approval, given on the relay site
	const pay = await callText('browser_click', {
		ref: refOf(details.text, /button "Paga 48,90 €"/),
		intent: 'Pay the Frecciarossa 9512 ticket, €48.90'
	});
	const approvalId = /Approval id: ([\w-]+)/.exec(pay.text)?.[1];
	assert(approvalId, `the pay click waits for approval: ${pay.text}`);
	step(`pay click stopped by the guard (approval ${approvalId.slice(0, 8)}…)`);
	const stillPending = await callText('browser_read');
	assert(!stillPending.text.includes('PAGATO'), 'nothing was paid before the approval');

	const waiting = callText('browser_approval', { approvalId });
	await page.goto(`${RELAY}/approvals/${approvalId}`);
	await page.getByRole('button', { name: 'Approve' }).waitFor();
	if (SHOTS) await page.screenshot({ path: `${SHOTS}/approval.png`, fullPage: true });
	await page.getByRole('button', { name: 'Approve' }).click();
	const outcome = await waiting;
	assert(
		outcome.text.includes('Approved by the owner and done') && outcome.text.includes('PAGATO'),
		`approved action ran: ${outcome.text.slice(0, 400)}`
	);
	step('owner approved on the site → the parked action ran, agent got the new page');

	// A second approval, rejected: the agent is told not to retry
	await callText('browser_navigate', { history: 'reload' });
	const again = await callText('browser_snapshot');
	const pay2 = await callText('browser_click', { ref: refOf(again.text, /button "Paga 48,90 €"/) });
	const secondId = /Approval id: ([\w-]+)/.exec(pay2.text)?.[1]!;
	const waiting2 = callText('browser_approval', { approvalId: secondId });
	await page.goto(`${RELAY}/approvals/${secondId}`);
	await page.getByRole('button', { name: 'Reject' }).click();
	const rejected = await waiting2;
	assert(rejected.text.includes('rejected'), `rejection reported: ${rejected.text}`);
	const after = await callText('browser_read');
	assert(!after.text.includes('PAGATO'), 'a rejected action never runs');
	step('rejected approval: the action never ran');

	// Handoff: the owner logs in from the live view, typing with the real keyboard, then hands back
	const handoff = callText('browser_handoff', { reason: 'Log in with your password' });
	await page.goto(`${RELAY}/live`);
	await page.getByText('Your turn: Log in with your password').waitFor();
	const blocked = await callText('browser_click', {
		ref: refOf(again.text, /link "Dettagli tariffa"/)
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
	step('the typed password is not in the snapshot the agent sees');
}

// The chat panel (MCP App) in a test host, like Claude renders it
if (process.env.HOST_URL) await panelFlows(process.env.HOST_URL);

// The live page renders for the owner
await page.goto(`${RELAY}/live`);
await page.waitForTimeout(4000);
if (SHOTS) await page.screenshot({ path: `${SHOTS}/live.png` });
await page.goto(`${RELAY}/`);
await page.waitForTimeout(2000);
if (SHOTS) await page.screenshot({ path: `${SHOTS}/overview.png` });
step('live and overview pages rendered');

await browser.close();
console.log('\nSMOKE OK');
