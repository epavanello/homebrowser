import { query } from '$app/server';
import { recentActivity } from '#lib/server/activity.ts';
import { requireUser } from '#lib/server/guards.ts';
import { nextChange } from '#lib/server/watch.ts';

export const watchActivity = query.live(async function* () {
	requireUser();
	while (true) {
		yield await recentActivity(300);
		await nextChange(15_000);
	}
});
