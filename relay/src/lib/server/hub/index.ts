/**
 * WebSocket entry points of the relay, wired to the HTTP server's `upgrade` event by
 * `server.js` (production) and by the Vite plugin in `vite.config.ts` (development):
 *
 * - `/daemon`: a daemon dials in with `Authorization: Bearer <machine token>`; the token says
 *   which of the user's machines it is.
 * - `/live/socket?grant=<token>`: a live viewer (relay site or chat panel) with a single-use grant.
 *
 * Everything else is refused before the WebSocket handshake.
 */
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import { record } from '#lib/server/activity.ts';
import { machineForToken, markConnected } from '#lib/server/machines.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import { daemonFor } from './core.ts';
import { redeemGrant } from './grants.ts';
import { viewers } from './viewers.ts';

export { daemonFor, disconnect, dropLink, notifyChanged } from './core.ts';
export { DaemonError, type DaemonStatus } from './daemon.ts';
export { humanControlRemainingMs } from './control.ts';
export { issueGrant } from './grants.ts';
export { viewers, type ViewerNotice, type ViewerState } from './viewers.ts';

const daemonServer = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024 });
const viewerServer = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

function refuse(socket: Duplex, status: number, message: string): void {
	socket.write(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
	socket.destroy();
}

/** Client IP behind the reverse proxy (Traefik sets X-Real-IP) */
const clientIp = (request: IncomingMessage) =>
	String(request.headers['x-real-ip'] ?? request.socket.remoteAddress ?? 'unknown');

export function handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
	const url = new URL(request.url ?? '/', 'http://relay');
	const ip = clientIp(request);
	if (!checkRateLimit(`ws:${ip}`, 60, 60_000).allowed)
		return refuse(socket, 429, 'Too Many Requests');

	if (url.pathname === '/daemon') {
		const header = request.headers.authorization ?? '';
		const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
		void machineForToken(token).then(
			(machine) => {
				if (!machine) {
					void record({
						kind: 'daemon',
						action: 'refused',
						detail: `Unknown daemon token from ${ip}`,
						outcome: 'error'
					});
					return refuse(socket, 401, 'Unauthorized');
				}
				daemonServer.handleUpgrade(request, socket, head, (ws) => {
					const link = daemonFor(machine.id);
					link.attach(ws);
					const event = { userId: machine.userId, machineName: machine.name };
					void record({
						kind: 'daemon',
						action: 'connected',
						detail: `Daemon connected from ${ip}`,
						...event
					});
					let marked = false;
					const off = link.onStatus((status) => {
						if (!status.online || marked) return;
						marked = true;
						void markConnected(machine.id, status.browser);
					});
					ws.on('close', () => {
						off();
						void record({
							kind: 'daemon',
							action: 'disconnected',
							detail: 'Daemon disconnected',
							...event
						});
					});
				});
			},
			() => refuse(socket, 503, 'Service Unavailable')
		);
		return;
	}

	if (url.pathname === '/live/socket') {
		const grant = redeemGrant(url.searchParams.get('grant') ?? '');
		if (!grant) return refuse(socket, 401, 'Unauthorized');
		viewerServer.handleUpgrade(request, socket, head, (ws) => viewers.add(ws, grant));
		return;
	}

	refuse(socket, 404, 'Not Found');
}

/** Exposed for `server.js` and the dev plugin, which live outside SvelteKit's module graph */
(
	globalThis as typeof globalThis & { __homebrowserUpgrade?: typeof handleUpgrade }
).__homebrowserUpgrade = handleUpgrade;
