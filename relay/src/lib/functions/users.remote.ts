import { command, form, query } from '$app/server';
import { z } from 'zod';
import { requireAdmin } from '#lib/server/guards.ts';
import {
	createLink,
	listPendingLinks,
	listPeople,
	removePerson,
	revokeLink
} from '#lib/server/users.ts';

/** The admin's page: accounts and the links not used yet */
export const getPeople = query(async () => {
	const admin = requireAdmin();
	const [people, links] = await Promise.all([listPeople(), listPendingLinks()]);
	return { adminId: admin.id, people, links };
});

/** An invitation link, shown once in the result */
export const createInvite = form(
	z.object({ name: z.string().trim().max(60).optional() }),
	async ({ name }) => {
		const admin = requireAdmin();
		const link = await createLink({ adminId: admin.id, name });
		void getPeople().refresh();
		return link;
	}
);

/** A one-time sign-in link to a member's account (they lost their passkey), shown once */
export const createSignInLink = command(z.string().max(64), async (userId) => {
	const admin = requireAdmin();
	const link = await createLink({ adminId: admin.id, forUser: userId });
	void getPeople().refresh();
	return link;
});

export const revokeInvite = command(z.string().max(64), async (id) => {
	const admin = requireAdmin();
	await revokeLink(admin.id, id);
	void getPeople().refresh();
});

export const removeMember = command(z.string().max(64), async (id) => {
	const admin = requireAdmin();
	await removePerson(admin.id, id);
	void getPeople().refresh();
});
