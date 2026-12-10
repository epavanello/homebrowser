import { ORIGIN } from '$app/env/private';
import { command, getRequestEvent, query } from '$app/server';
import { z } from 'zod';
import { auth } from '#lib/server/auth.ts';
import { disconnectClient, listClients } from '#lib/server/clients.ts';
import { requireUser } from '#lib/server/guards.ts';
import { getActiveMachine } from '#lib/server/machines.ts';

export const getSettings = query(async () => {
	const user = requireUser();
	const { request } = getRequestEvent();
	const [passkeys, clients] = await Promise.all([
		auth.api.listPasskeys({ headers: request.headers }),
		listClients(user.id)
	]);
	return {
		email: user.email,
		name: user.name,
		admin: user.role === 'admin',
		mcpUrl: `${ORIGIN}/mcp`,
		passkeys: passkeys.map((key) => ({
			id: key.id,
			name: key.name ?? 'Passkey',
			createdAt: key.createdAt ? new Date(key.createdAt) : null
		})),
		clients: await Promise.all(
			clients.map(async (client) => ({
				...client,
				machine: (await getActiveMachine(user.id, client.clientId))?.name ?? null
			}))
		)
	};
});

export const removePasskey = command(z.string().max(200), async (id) => {
	requireUser();
	const { request } = getRequestEvent();
	await auth.api.deletePasskey({ body: { id }, headers: request.headers });
	void getSettings().refresh();
});

export const disconnect = command(z.string().max(500), async (clientId) => {
	const user = requireUser();
	await disconnectClient(user.id, clientId);
	void getSettings().refresh();
});
