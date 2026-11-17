/**
 * WebSocket entry points of the relay, wired to the HTTP server's `upgrade` event by
 * `server.js` (production) and by the Vite plugin in `vite.config.ts` (development):
 *
 * - `/daemon`: the home daemon dials in with `Authorization: Bearer <DAEMON_TOKEN>`.
 * - `/live/socket?grant=<token>`: a live viewer (relay site or chat panel) with a single-use grant.
 *
 * Everything else is refused before the WebSocket handshake.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { DAEMON_TOKEN } from '$app/env/private';
import { WebSocketServer } from 'ws';
import { record } from '#lib/server/activity.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { daemon } from './core.ts';
import { redeemGrant } from './grants.ts';
import { viewers } from './viewers.ts';

export { daemon, notifyChanged } from './core.ts';
export { DaemonError, type DaemonStatus } from './daemon.ts';
export { humanControlRemainingMs } from './control.ts';
export { issueGrant } from './grants.ts';
export { viewers, type ViewerNotice, type ViewerState } from './viewers.ts';

const digest = (value: string) => createHash('sha256').update(value).digest();

const daemonServer = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 });
const viewerServer = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

function refuse(socket: Duplex, status: number, message: string): void {
	socket.write(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
	socket.destroy();
}

/** Client IP behind the reverse proxy (Traefik sets X-Real-IP) */
const clientIp = (request: IncomingMessage) =>
	String(request.headers['x-real-ip'] ?? request.socket.remoteAddress ?? 'unknown');

function validDaemonToken(header: string | undefined): boolean {
	if (!DAEMON_TOKEN || DAEMON_TOKEN.length < 16) return false;
	const token = header?.startsWith('Bearer ') ? header.slice(7).trim() : '';
	return token.length > 0 && timingSafeEqual(digest(token), digest(DAEMON_TOKEN));
}

export function handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
	const url = new URL(request.url ?? '/', 'http://relay');
	const ip = clientIp(request);
	if (!checkRateLimit(`ws:${ip}`, 60, 60_000).allowed)
		return refuse(socket, 429, 'Too Many Requests');

	if (url.pathname === '/daemon') {
		if (!validDaemonToken(request.headers.authorization)) {
			void record({
				kind: 'daemon',
				action: 'refused',
				detail: `Bad daemon token from ${ip}`,
				outcome: 'error'
			});
			return refuse(socket, 401, 'Unauthorized');
		}
		daemonServer.handleUpgrade(request, socket, head, (ws) => {
			daemon.attach(ws);
			void record({
				kind: 'daemon',
				action: 'connected',
				detail: `Home daemon connected from ${ip}`
			});
			ws.on(
				'close',
				() =>
					void record({
						kind: 'daemon',
						action: 'disconnected',
						detail: 'Home daemon disconnected'
					})
			);
		});
		return;
	}

	if (url.pathname === '/live/socket') {
		const grant = redeemGrant(url.searchParams.get('grant') ?? '');
		if (!grant) return refuse(socket, 401, 'Unauthorized');
		viewerServer.handleUpgrade(request, socket, head, (ws) => viewers.add(ws, grant.via));
		return;
	}

	refuse(socket, 404, 'Not Found');
}

/** Exposed for `server.js` and the dev plugin, which live outside SvelteKit's module graph */
(
	globalThis as typeof globalThis & { __homebrowserUpgrade?: typeof handleUpgrade }
).__homebrowserUpgrade = handleUpgrade;
