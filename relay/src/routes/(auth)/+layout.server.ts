import { redirect } from '@sveltejs/kit';
import { safeRedirectPath } from '#lib/core/redirects.ts';
import { ownerExists, ownerKeyConfigured } from '#lib/server/owner.ts';
import type { LayoutServerLoad } from './$types';

/** Consent needs a session; login and setup are for signed-out visitors only */
export const load: LayoutServerLoad = async ({ locals, route, url }) => {
	const redirectTo = safeRedirectPath(url.searchParams.get('redirectTo'));
	if (locals.user && route.id !== '/(auth)/consent') redirect(303, redirectTo);
	const hasOwner = await ownerExists();
	if (!hasOwner && route.id === '/(auth)/login') {
		redirect(303, `/setup${url.search}`);
	}
	return { redirectTo, hasOwner, ownerKeyConfigured: ownerKeyConfigured() };
};
