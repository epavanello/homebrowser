import { command, getRequestEvent } from '$app/server';
import { z } from 'zod';
import { decideConsent } from '#lib/server/consent.ts';
import { requireUser } from '#lib/server/guards.ts';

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
