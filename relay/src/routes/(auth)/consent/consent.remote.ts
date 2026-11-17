import { command, getRequestEvent } from '$app/server';
import { error } from '@sveltejs/kit';
import { z } from 'zod';
import { decideConsent } from '#lib/server/consent.ts';
import { requireUser } from '#lib/server/guards.ts';
import { decideSwitchRequest } from '#lib/server/mcp/index.ts';

/** Allow (with the chosen machine) or deny the MCP client; the page then goes to `url` */
export const answerConsent = command(
	z.object({
		oauthQuery: z.string().min(1).max(8000),
		accept: z.boolean(),
		machineId: z.string().max(64).nullable()
	}),
	async ({ oauthQuery, accept, machineId }) => {
		const user = requireUser();
		const { request } = getRequestEvent();
		return decideConsent({ request, userId: user.id, oauthQuery, accept, machineId });
	}
);

/** The human confirms or refuses a machine switch asked by an MCP client */
export const decideSwitch = command(
	z.object({ requestId: z.string().min(1).max(64), confirm: z.boolean() }),
	async ({ requestId, confirm }) => {
		const user = requireUser();
		const settled = await decideSwitchRequest({ requestId, userId: user.id, confirm });
		if (!settled)
			error(404, 'This request expired or was already answered.', { code: 'NOT_FOUND' });
	}
);
