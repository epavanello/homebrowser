import { command, query } from '$app/server';
import { error } from '@sveltejs/kit';
import { z } from 'zod';
import { decideApproval, getApproval, listApprovals } from '#lib/server/approvals.ts';
import { requireUser } from '#lib/server/guards.ts';
import { nextChange } from '#lib/server/watch.ts';

export const watchApprovals = query.live(async function* () {
	requireUser();
	while (true) {
		yield (await listApprovals(100)).map(({ screenshot: _s, box: _b, ...rest }) => rest);
		await nextChange(30_000);
	}
});

export const watchApproval = query.live(z.string().max(64), async function* (id) {
	requireUser();
	while (true) {
		const view = await getApproval(id);
		if (!view) error(404, 'This approval does not exist.', { code: 'NOT_FOUND' });
		yield view;
		await nextChange(30_000);
	}
});

/** The owner's decision from the relay site (always allowed, unlike the chat panel) */
export const decide = command(
	z.object({ id: z.string().max(64), approve: z.boolean() }),
	async ({ id, approve }) => {
		requireUser();
		const view = await decideApproval({ id, approve, via: 'web' });
		return { status: view.status, outcome: view.outcome };
	}
);
