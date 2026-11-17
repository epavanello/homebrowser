import { command, getRequestEvent } from '$app/server';
import { z } from 'zod';
import { decideConsent } from '#lib/server/consent.ts';
import { requireUser } from '#lib/server/guards.ts';

/** Allow or deny the MCP client; the page then sends the browser to `url` */
export const answerConsent = command(
	z.object({ oauthQuery: z.string().min(1).max(8000), accept: z.boolean() }),
	async ({ oauthQuery, accept }) => {
		requireUser();
		const { request } = getRequestEvent();
		return decideConsent(request, oauthQuery, accept);
	}
);
