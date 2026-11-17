import { ORIGIN } from '$app/env/private';
import { command, getRequestEvent, query } from '$app/server';
import { z } from 'zod';
import { auth } from '#lib/server/auth.ts';
import { disconnectClient, listClients } from '#lib/server/clients.ts';
import { requireUser } from '#lib/server/guards.ts';
import { getActiveMachine, listMachines } from '#lib/server/machines.ts';
import { applySwitch } from '#lib/server/mcp/index.ts';

export const getSettings = query(async () => {
	const user = requireUser();
	const { request } = getRequestEvent();
	const [passkeys, clients, machines] = await Promise.all([
		auth.api.listPasskeys({ headers: request.headers }),
		listClients(user.id),
		listMachines(user.id)
	]);
	return {
		email: user.email,
		mcpUrl: `${ORIGIN}/mcp`,
		passkeys: passkeys.map((key) => ({
			id: key.id,
			name: key.name ?? 'Passkey',
			createdAt: key.createdAt ? new Date(key.createdAt) : null
		})),
		machines: machines.map((item) => ({ value: item.id, label: item.name })),
		clients: await Promise.all(
			clients.map(async (client) => ({
				...client,
				machineId: (await getActiveMachine(user.id, client.clientId))?.id ?? null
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

/** The human picks the machine a client uses (no confirmation needed: it is the human) */
export const setClientMachine = command(
	z.object({
		clientId: z.string().max(500),
		clientName: z.string().max(200),
		machineId: z.string().max(64)
	}),
	async ({ clientId, clientName, machineId }) => {
		const user = requireUser();
		await applySwitch({ userId: user.id, clientId, clientName }, machineId, 'settings');
		void getSettings().refresh();
	}
);
