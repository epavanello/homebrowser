import { DAEMON_TOKEN, ORIGIN, SETUP_TOKEN } from '$app/env/private';
import { query } from '$app/server';
import { recentActivity } from '#lib/server/activity.ts';
import { pendingApprovals } from '#lib/server/approvals.ts';
import { requireUser } from '#lib/server/guards.ts';
import { currentHandoff } from '#lib/server/handoffs.ts';
import { daemon, viewers } from '#lib/server/hub/index.ts';
import { nextChange } from '#lib/server/watch.ts';

async function overview() {
	const status = daemon.status;
	const [approvals, handoff, activity] = await Promise.all([
		pendingApprovals(),
		currentHandoff(),
		recentActivity(8)
	]);
	return {
		mcpUrl: `${ORIGIN}/mcp`,
		relayUrl: ORIGIN,
		daemon: {
			online: status.online,
			browser: status.browser,
			connectedAt: status.connectedAt ? new Date(status.connectedAt) : null,
			tabs: status.state?.tabs ?? []
		},
		daemonTokenSet: Boolean(DAEMON_TOKEN && DAEMON_TOKEN.length >= 16),
		ownerKeySet: Boolean(SETUP_TOKEN && SETUP_TOKEN.length >= 16),
		viewers: viewers.count,
		approvals: approvals.map(({ screenshot: _s, box: _b, ...rest }) => rest),
		handoff,
		activity: activity.map((row) => ({ ...row, at: row.at }))
	};
}

/** The dashboard, live: re-sent whenever the daemon, approvals or handoffs change */
export const watchOverview = query.live(async function* () {
	requireUser();
	while (true) {
		yield await overview();
		await nextChange();
	}
});
