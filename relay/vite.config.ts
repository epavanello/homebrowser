import tailwindcss from '@tailwindcss/vite';
import adapter from '@sveltejs/adapter-node';
import { sveltekit } from '@sveltejs/kit/vite';
import type { IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

type Upgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => void;
const upgradeHandler = () =>
	(globalThis as typeof globalThis & { __homebrowserUpgrade?: Upgrade }).__homebrowserUpgrade;

/**
 * Development only: route the relay's WebSocket paths (`/daemon`, `/live/socket`) to the hub,
 * as `server.js` does in production. The hub registers itself when the server hooks load,
 * which happens on the first request: an early upgrade warms the server up first.
 */
function devWebSockets(): Plugin {
	return {
		name: 'homebrowser-dev-websockets',
		configureServer(server) {
			server.httpServer?.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => {
				const path = (request.url ?? '').split('?')[0];
				if (path !== '/daemon' && path !== '/live/socket') return;
				const ready = upgradeHandler();
				if (ready) return ready(request, socket, head);
				const { port } = server.httpServer!.address() as AddressInfo;
				fetch(`http://127.0.0.1:${port}/health`)
					.catch(() => {})
					.finally(() => {
						const handle = upgradeHandler();
						if (handle) handle(request, socket, head);
						else socket.destroy();
					});
			});
		}
	};
}

export default defineConfig({
	plugins: [
		tailwindcss(),
		devWebSockets(),
		sveltekit({
			compilerOptions: {
				runes: ({ filename }) =>
					filename.split(/[/\\]/).includes('node_modules') ? undefined : true,
				experimental: { async: true }
			},
			adapter: adapter(),
			experimental: { remoteFunctions: true },
			// The origin check is reimplemented in hooks (`isCrossSiteFormRequest`) so that the
			// OAuth token/register endpoints accept form posts from non-browser MCP clients
			csrf: { trustedOrigins: ['*'] },
			csp: {
				mode: 'auto',
				directives: {
					'default-src': ['self'],
					'script-src': ['self'],
					'style-src': ['self', 'unsafe-inline'],
					// Live frames are drawn from blobs; review screenshots are data URLs
					'img-src': ['self', 'data:', 'blob:'],
					'font-src': ['self', 'data:'],
					'connect-src': ['self'],
					'object-src': ['none'],
					'base-uri': ['self'],
					'form-action': ['self'],
					'frame-ancestors': ['none']
				}
			}
		})
	],
	test: {
		expect: { requireAssertions: true },
		environment: 'node',
		include: ['src/**/*.{test,spec}.{js,ts}']
	}
});
