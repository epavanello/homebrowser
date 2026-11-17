import { query } from '$app/server';
import { recentActivity } from '#lib/server/activity.ts';
import { requireUser } from '#lib/server/guards.ts';
import { nextChange } from '#lib/server/watch.ts';

export const watchActivity = query.live(async function* () {
	const user = requireUser();
	while (true) {
		yield await recentActivity(user.id, 300);
		await nextChange(15_000);
	}
});
