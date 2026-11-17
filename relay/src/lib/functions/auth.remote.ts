import { command, form, getRequestEvent } from '$app/server';
import { redirect } from '@sveltejs/kit';
import { z } from 'zod';
import { safeRedirectPath } from '#lib/core/redirects.ts';
import { auth } from '#lib/server/auth.ts';
import { signInWithOwnerKey } from '#lib/server/owner.ts';

/** Setup (first visit) and recovery: the owner key from `SETUP_TOKEN` */
export const ownerKeySignIn = form(
	z.object({
		key: z.string().min(1, { error: 'Paste your owner key.' }).max(200),
		redirectTo: z.string().max(2000).optional()
	}),
	async ({ key, redirectTo }) => {
		const { request, getClientAddress } = getRequestEvent();
		await signInWithOwnerKey({ key, headers: request.headers, ip: getClientAddress() });
		redirect(303, safeRedirectPath(redirectTo));
	}
);

export const signOut = command(async () => {
	const { request } = getRequestEvent();
	await auth.api.signOut({ headers: request.headers });
});
