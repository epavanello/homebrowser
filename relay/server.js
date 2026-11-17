// Production entry: the SvelteKit app (adapter-node handler) plus the relay's WebSockets.
// SvelteKit has no WebSocket support, so `upgrade` requests are handed to the hub, which the
// server hooks registered on `globalThis` while the handler initialised.
import { createServer } from 'node:http';

// Coolify's generated URL carries the container port (`https://host:3000`); the public origin
// is on 443. adapter-node reads ORIGIN itself, so fix it before loading the handler (src/env.ts
// applies the same rule to the app).
if (process.env.ORIGIN) {
	process.env.ORIGIN = process.env.ORIGIN.replace(/\/+$/, '').replace(
		/^(https:\/\/[^/:]+):3000$/,
		'$1'
	);
}
const { handler } = await import('./build/handler.js');

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '0.0.0.0';

const server = createServer(handler);
server.on('upgrade', (request, socket, head) => {
	const upgrade = globalThis.__homebrowserUpgrade;
	if (upgrade) upgrade(request, socket, head);
	else socket.destroy();
});
server.listen(port, host, () => console.log(`[relay] listening on ${host}:${port}`));

const shutdown = () => server.close(() => process.exit(0));
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
