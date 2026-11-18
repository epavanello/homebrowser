/**
 * Every environment variable the daemon reads. In the container they come from
 * `docker-compose.daemon.yml`; locally from `.env` (`pnpm dev` loads it).
 */
import { existsSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { join } from 'node:path';

const optional = (value: string | undefined) => (value?.trim() ? value.trim() : undefined);

function required(name: string): string {
	const value = optional(process.env[name]);
	if (!value) throw new Error(`${name} is not set (see daemon/.env.example)`);
	return value;
}

function positiveInt(name: string, fallback: number): number {
	const value = optional(process.env[name]);
	if (!value) return fallback;
	const parsed = Number(value);
	if (!Number.isInteger(parsed) || parsed <= 0)
		throw new Error(`${name} must be a positive integer`);
	return parsed;
}

const list = (value: string | undefined) =>
	(value ?? '')
		.split(',')
		.map((item) => item.trim().toLowerCase())
		.filter(Boolean);

/** Google Chrome first (the most ordinary fingerprint), then Chromium; Linux and macOS */
const BROWSER_CANDIDATES = [
	'/opt/google/chrome/chrome',
	'/usr/bin/google-chrome-stable',
	'/usr/bin/chromium',
	'/usr/bin/chromium-browser',
	'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
	'/Applications/Chromium.app/Contents/MacOS/Chromium'
];

/** Native runs keep the profile in the user's data folder; the container sets PROFILE_DIR=/data/profile */
function defaultProfileDir(): string {
	if (platform() === 'darwin')
		return join(homedir(), 'Library/Application Support/homebrowser/profile');
	const data = optional(process.env.XDG_DATA_HOME) ?? join(homedir(), '.local/share');
	return join(data, 'homebrowser/profile');
}

function browserPath(): string {
	const configured = optional(process.env.BROWSER_PATH);
	if (configured) return configured;
	const found = BROWSER_CANDIDATES.find((path) => existsSync(path));
	if (!found) throw new Error(`No Chrome/Chromium found; set BROWSER_PATH`);
	return found;
}

/** `https://relay.example.com` → `wss://relay.example.com/daemon` */
function daemonUrl(relay: string): string {
	const url = new URL(relay);
	if (url.protocol === 'https:') url.protocol = 'wss:';
	else if (url.protocol === 'http:') url.protocol = 'ws:';
	if (url.pathname === '/' || url.pathname === '') url.pathname = '/daemon';
	return url.toString();
}

export type Config = ReturnType<typeof loadConfig>;

export function loadConfig() {
	const width = positiveInt('SCREEN_WIDTH', 1280);
	const height = positiveInt('SCREEN_HEIGHT', 800);
	return {
		/** Where the daemon dials out to: the relay's public URL */
		relayUrl: daemonUrl(required('RELAY_URL')),
		/** Shared secret with the relay (`DAEMON_TOKEN` there too) */
		token: required('DAEMON_TOKEN'),
		/** Persistent profile: cookies and logins survive restarts. Never saved passwords. */
		profileDir: optional(process.env.PROFILE_DIR) ?? defaultProfileDir(),
		browserPath: browserPath(),
		screen: { width, height },
		/**
		 * Linux: a private virtual display (Xvfb), full screen, by default. A desktop session's
		 * `DISPLAY` (a desktop session's screen, inherited by systemd user services) is ignored
		 * unless START_XVFB=false: then the browser is a normal window on that display.
		 * macOS: always a real window (see hideWindow).
		 */
		startXvfb: platform() === 'linux' && optional(process.env.START_XVFB) !== 'false',
		/**
		 * A real window placed off screen: still rendered and visible to pages (not headless),
		 * but out of the way on a desktop you work at. Ignored on Xvfb, already private.
		 */
		hideWindow: optional(process.env.HIDE_WINDOW) === 'true',
		/** Browser language: the machine's own locale unless set */
		locale:
			optional(process.env.BROWSER_LOCALE) ??
			Intl.DateTimeFormat().resolvedOptions().locale ??
			'en-US',
		homeUrl: optional(process.env.HOME_URL) ?? 'about:blank',
		/** Hosts the agent may never open (suffix match: `bank.example` also blocks `www.bank.example`) */
		blockedHosts: list(process.env.BLOCKED_HOSTS),
		/** Extra words that make a click need approval (comma-separated, any language) */
		extraConfirmWords: list(process.env.GUARD_CONFIRM_WORDS),
		/** Extra payment-provider hosts: every click there needs approval, typing is the human's */
		extraPaymentHosts: list(process.env.GUARD_PAYMENT_HOSTS),
		frameQuality: positiveInt('FRAME_QUALITY', 70)
	};
}
