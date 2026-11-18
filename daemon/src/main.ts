/**
 * Homebrowser daemon: runs the browser on this machine and dials out to the relay. Opens no port.
 */
import { Agent } from './agent.ts';
import { HomeBrowser } from './browser.ts';
import { loadConfig } from './config.ts';
import { RelayLink } from './link.ts';

const config = loadConfig();
const browser = new HomeBrowser(config);

await browser.start();
console.log(`[browser] ${browser.version} (${config.browserPath}), profile ${config.profileDir}`);

const link = new RelayLink(browser, new Agent(browser));
link.start();

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
	process.on(signal, async () => {
		console.log(`[daemon] ${signal}, closing the browser`);
		await browser.stop();
		process.exit(0);
	});
}
