/**
 * Installs and manages the daemon as a background service. `DAEMON_MODE` in `daemon/.env`
 * picks how it runs (the same `.env` serves both):
 * - `native` (default): no Docker. Linux: a systemd USER service; macOS: a LaunchAgent.
 *   Lighter and faster, less isolated.
 * - `docker`: `compose.daemon.yml` (Chrome in a container, managed policies). Heavier, isolated.
 *   Runs the published image, pulled again on every install (= update); `DAEMON_BUILD=true`
 *   builds this checkout instead.
 *
 *   pnpm daemon:install     # checks .env, browser and display, then installs and starts
 *   pnpm daemon:status
 *   pnpm daemon:logs
 *   pnpm daemon:uninstall
 *   pnpm daemon:login       # stops the service, opens the real Chrome on its profile for
 *                           # manual logins, restarts the service when you close it
 *
 * The service runs as you: Chrome can read what you can read. For more isolation create a
 * dedicated user (docs/deploy.md) and install the service as that user.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const DAEMON_DIR = resolve(import.meta.dirname, '..');
const ENV_FILE = join(DAEMON_DIR, '.env');
const NAME = 'homebrowser-daemon';
const LABEL = 'app.homebrowser.daemon';
const UNIT = join(homedir(), '.config/systemd/user', `${NAME}.service`);
const PLIST = join(homedir(), 'Library/LaunchAgents', `${LABEL}.plist`);
const MAC_LOG = join(homedir(), 'Library/Logs', `${NAME}.log`);

const COMPOSE = join(DAEMON_DIR, '..', 'compose.daemon.yml');

const command = process.argv[2] ?? 'install';
const isMac = platform() === 'darwin';

function fail(message: string): never {
	console.error(`✗ ${message}`);
	process.exit(1);
}

const run = (file: string, args: string[]) => execFileSync(file, args, { stdio: 'inherit' });

function readEnv(): Record<string, string> {
	if (!existsSync(ENV_FILE)) {
		fail(`Missing ${ENV_FILE}. Copy daemon/.env.example there and set RELAY_URL and DAEMON_TOKEN.`);
	}
	const env: Record<string, string> = {};
	for (const line of readFileSync(ENV_FILE, 'utf8').split('\n')) {
		const match = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
		if (match) env[match[1]!] = match[2]!.replace(/^["']|["']$/g, '').replace(/(^|\s+)#.*$/, '');
	}
	return env;
}

function checks(native: boolean): void {
	const env = readEnv();
	if (!env.RELAY_URL) fail('RELAY_URL is empty in daemon/.env.');
	if (!env.DAEMON_TOKEN?.startsWith('hb_')) {
		fail(
			'DAEMON_TOKEN in daemon/.env must be a machine token (relay → Machines → Add machine, starts with hb_).'
		);
	}
	console.log(`✓ .env: relay ${env.RELAY_URL}, token hb_…${env.DAEMON_TOKEN.slice(-4)}`);
	if (!native) return;
	const [major] = process.versions.node.split('.').map(Number);
	if (major! < 24) fail(`Node ${process.versions.node}: the daemon needs Node 24 or newer.`);
	if (!existsSync(join(DAEMON_DIR, 'node_modules/patchright'))) {
		fail('Dependencies missing: run `pnpm install` in the repository first.');
	}
	const browsers = [
		env.BROWSER_PATH,
		'/opt/google/chrome/chrome',
		'/usr/bin/google-chrome-stable',
		'/usr/bin/chromium',
		'/usr/bin/chromium-browser',
		'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
	].filter(Boolean) as string[];
	const browser = browsers.find((path) => existsSync(path));
	if (!browser)
		fail('No Chrome or Chromium found. Install Google Chrome (or set BROWSER_PATH in .env).');
	console.log(`✓ browser: ${browser}`);
	if (!isMac && env.START_XVFB !== 'false') {
		const xvfb = spawnSync('sh', ['-c', 'command -v Xvfb']).status === 0;
		if (!xvfb)
			fail(
				'No display and no Xvfb: install it with `sudo apt install xvfb` (or set DISPLAY in .env).'
			);
		console.log('✓ display: a private Xvfb, started by the daemon');
	}
}

function installLinux(): void {
	mkdirSync(dirname(UNIT), { recursive: true });
	writeFileSync(
		UNIT,
		`[Unit]
Description=Homebrowser daemon (a browser for AI agents)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=${DAEMON_DIR}
ExecStart=${process.execPath} --env-file=${ENV_FILE} ${join(DAEMON_DIR, 'src/main.ts')}
Restart=always
RestartSec=10
# The browser is the heavy part: keep it from starving the rest of the machine
MemoryHigh=2G
Nice=5

[Install]
WantedBy=default.target
`
	);
	run('systemctl', ['--user', 'daemon-reload']);
	run('systemctl', ['--user', 'enable', `${NAME}.service`]);
	// `enable --now` leaves an already running daemon on the old code: restart picks up the update
	run('systemctl', ['--user', 'restart', `${NAME}.service`]);
	const linger =
		spawnSync('loginctl', [
			'show-user',
			process.env.USER ?? '',
			'-p',
			'Linger'
		]).stdout?.toString() ?? '';
	if (!linger.includes('Linger=yes')) {
		console.log(
			`! To keep it running after logout and reboot: sudo loginctl enable-linger ${process.env.USER}`
		);
	}
	console.log(`✓ installed ${UNIT}\n  logs: pnpm daemon:logs`);
}

function installMac(): void {
	mkdirSync(dirname(PLIST), { recursive: true });
	writeFileSync(
		PLIST,
		`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key><string>${LABEL}</string>
	<key>ProgramArguments</key>
	<array>
		<string>${process.execPath}</string>
		<string>--env-file=${ENV_FILE}</string>
		<string>${join(DAEMON_DIR, 'src/main.ts')}</string>
	</array>
	<key>WorkingDirectory</key><string>${DAEMON_DIR}</string>
	<key>RunAtLoad</key><true/>
	<key>KeepAlive</key><true/>
	<key>StandardOutPath</key><string>${MAC_LOG}</string>
	<key>StandardErrorPath</key><string>${MAC_LOG}</string>
</dict>
</plist>
`
	);
	spawnSync('launchctl', ['unload', PLIST]);
	run('launchctl', ['load', '-w', PLIST]);
	console.log(`✓ installed ${PLIST}\n  logs: ${MAC_LOG}`);
}

const mode = existsSync(ENV_FILE) ? (readEnv().DAEMON_MODE ?? 'native') : 'native';
if (mode !== 'native' && mode !== 'docker')
	fail(`DAEMON_MODE must be native or docker, not ${mode}.`);

/** `docker compose` with the daemon's own .env (RELAY_URL, DAEMON_TOKEN, options) */
const compose = (...args: string[]) =>
	spawnSync('docker', ['compose', '-f', COMPOSE, '--env-file', ENV_FILE, ...args], {
		stdio: 'inherit'
	});

if (mode === 'docker') {
	if (command === 'login') {
		fail('login needs DAEMON_MODE=native: in Docker the profile lives in the container volume.');
	}
	if (command === 'install') {
		checks(false);
		// A native service left from before would run a second browser with the same token
		if (existsSync(UNIT) || existsSync(PLIST)) {
			fail(
				'A native service is installed: run `pnpm daemon:uninstall` with DAEMON_MODE=native first.'
			);
		}
		const build = readEnv().DAEMON_BUILD === 'true';
		process.exit(compose('up', '-d', ...(build ? ['--build'] : ['--pull', 'always'])).status ?? 1);
	}
	if (command === 'uninstall') process.exit(compose('down').status ?? 1);
	if (command === 'status') process.exit(compose('ps').status ?? 1);
	if (command === 'logs') process.exit(compose('logs', '-f').status ?? 1);
	fail(`Unknown command ${command}: install, uninstall, status, logs`);
}

/** Is the native service loaded/running right now? */
function serviceActive(): boolean {
	if (isMac) return spawnSync('launchctl', ['list', LABEL], { stdio: 'ignore' }).status === 0;
	return spawnSync('systemctl', ['--user', 'is-active', '--quiet', `${NAME}.service`]).status === 0;
}

const serviceControl = (action: 'stop' | 'start') => {
	if (isMac) {
		// `unload` without -w: KeepAlive would restart a plain `stop` at once
		if (action === 'stop') spawnSync('launchctl', ['unload', PLIST], { stdio: 'inherit' });
		else spawnSync('launchctl', ['load', PLIST], { stdio: 'inherit' });
	} else {
		spawnSync('systemctl', ['--user', action, `${NAME}.service`], { stdio: 'inherit' });
	}
};

/**
 * The daemon's own Chrome and profile, as a normal visible window, for logins by hand. A plain
 * Chrome (no automation) so Google and others do not balk. The profile holds one Chrome at a
 * time: the service is stopped meanwhile and restarted after.
 */
async function login(): Promise<void> {
	checks(true);
	if (!isMac && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
		fail('No desktop display here. Run this on the machine itself (or over `ssh -X`).');
	}
	// Same configuration the service reads, so the same browser, profile and locale
	Object.assign(process.env, readEnv());
	const { loadConfig } = await import('../src/config.ts');
	const { hardenProfile } = await import('../src/browser.ts');
	const config = loadConfig();
	const wasActive = serviceActive();
	if (wasActive) {
		console.log('… stopping the service');
		serviceControl('stop');
		await new Promise((resolve) => setTimeout(resolve, 2000));
	}
	mkdirSync(config.profileDir, { recursive: true });
	for (const lock of ['SingletonLock', 'SingletonSocket', 'SingletonCookie']) {
		rmSync(join(config.profileDir, lock), { force: true });
	}
	hardenProfile(config.profileDir);
	console.log(`✓ ${config.browserPath}\n  profile ${config.profileDir}`);
	console.log('Log in, then quit Chrome (⌘Q / close the last window) to restart the service.');
	spawnSync(
		config.browserPath,
		[
			`--user-data-dir=${config.profileDir}`,
			'--no-first-run',
			'--no-default-browser-check',
			'--password-store=basic',
			// Playwright launches the daemon's Chrome with a mock keychain: cookies are encrypted
			// with its key. The real Keychain's key could not read them (and would re-encrypt them
			// unreadable for the daemon): the same flag here keeps one key for both
			...(isMac ? ['--use-mock-keychain'] : []),
			`--lang=${config.locale}`,
			...(config.homeUrl === 'about:blank' ? [] : [config.homeUrl])
		],
		{ stdio: 'inherit' }
	);
	if (wasActive) {
		console.log('… restarting the service');
		serviceControl('start');
	}
	console.log('✓ done');
}

switch (command) {
	case 'login':
		await login();
		break;
	case 'install':
		checks(true);
		if (isMac) installMac();
		else installLinux();
		break;
	case 'uninstall':
		if (isMac) {
			spawnSync('launchctl', ['unload', '-w', PLIST], { stdio: 'inherit' });
			rmSync(PLIST, { force: true });
		} else {
			spawnSync('systemctl', ['--user', 'disable', '--now', `${NAME}.service`], {
				stdio: 'inherit'
			});
			rmSync(UNIT, { force: true });
			spawnSync('systemctl', ['--user', 'daemon-reload']);
		}
		console.log('✓ uninstalled (the browser profile is kept)');
		break;
	case 'status':
		if (isMac) spawnSync('launchctl', ['list', LABEL], { stdio: 'inherit' });
		else
			spawnSync('systemctl', ['--user', '--no-pager', 'status', `${NAME}.service`], {
				stdio: 'inherit'
			});
		break;
	case 'logs':
		if (isMac) spawnSync('tail', ['-f', MAC_LOG], { stdio: 'inherit' });
		else spawnSync('journalctl', ['--user', '-u', `${NAME}.service`, '-f'], { stdio: 'inherit' });
		break;
	default:
		fail(`Unknown command ${command}: install, uninstall, status, logs, login`);
}
