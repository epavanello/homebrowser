import { ORIGIN } from '$app/env/private';
import { command, form, query } from '$app/server';
import { error } from '@sveltejs/kit';
import type { CodeVersion } from 'protocol';
import { z } from 'zod';
import { recentActivity } from '#lib/server/activity.ts';
import { pendingApprovals } from '#lib/server/approvals.ts';
import { requireUser } from '#lib/server/guards.ts';
import { currentHandoff } from '#lib/server/handoffs.ts';
import { daemonFor, disconnect, dropLink, viewers } from '#lib/server/hub/index.ts';
import {
	createMachine as create,
	deleteMachine as remove,
	getMachine,
	listMachines,
	renameMachine as rename,
	rotateToken,
	type Machine
} from '#lib/server/machines.ts';
import { compareVersions, formatVersion, relayVersionText } from '#lib/server/version.ts';
import { nextChange } from '#lib/server/watch.ts';

const name = z.string().trim().min(1, { error: 'Give the machine a name.' }).max(60);

/** `9e58494 (2026-11-22 17:30 UTC)` and how it compares with the relay's code */
function daemonVersion(code: CodeVersion | null) {
	const version = formatVersion(code);
	const comparison = compareVersions(code);
	const text = comparison.text === version ? version : `${version} · ${comparison.text}`;
	return { version, comparison, text };
}

async function summary(machine: Machine) {
	const status = daemonFor(machine.id).status;
	const [approvals, handoff] = await Promise.all([
		pendingApprovals(machine.id),
		currentHandoff(machine.id)
	]);
	return {
		id: machine.id,
		name: machine.name,
		slug: machine.slug,
		tokenHint: machine.tokenHint,
		createdAt: machine.createdAt,
		lastConnectedAt: machine.lastConnectedAt,
		online: status.online,
		browser: status.browser ?? machine.browser,
		/** The connected daemon's code and how it compares with the relay's (owner pages only) */
		daemon: status.online ? daemonVersion(status.code) : null,
		connectedAt: status.connectedAt ? new Date(status.connectedAt) : null,
		tabs: status.state?.tabs ?? [],
		viewers: viewers.count(machine.id),
		approvals: approvals.map(({ screenshot: _s, box: _b, ...rest }) => rest),
		handoff
	};
}

/** The user's machines with live status, re-sent on every change */
export const watchMachines = query.live(async function* () {
	const user = requireUser();
	while (true) {
		const machines = await listMachines(user.id);
		yield {
			mcpUrl: `${ORIGIN}/mcp`,
			relayUrl: ORIGIN,
			relayVersion: relayVersionText(),
			machines: await Promise.all(machines.map(summary)),
			activity: await recentActivity(user.id, 8)
		};
		await nextChange();
	}
});

export const watchMachine = query.live(z.string().max(60), async function* (slug) {
	const user = requireUser();
	while (true) {
		const machine = await getMachine(user.id, slug);
		if (!machine) error(404, 'Machine not found.', { code: 'NOT_FOUND' });
		yield { ...(await summary(machine)), relayUrl: ORIGIN, relayVersion: relayVersionText() };
		await nextChange();
	}
});

/** Creates a machine; the daemon token is shown once, in the result */
export const createMachine = form(z.object({ name }), async ({ name: value }) => {
	const user = requireUser();
	const { machine, token } = await create(user.id, value);
	return { slug: machine.slug, name: machine.name, token };
});

export const rotateMachineToken = command(z.string().max(64), async (id) => {
	const user = requireUser();
	const token = await rotateToken(user.id, id);
	disconnect(id);
	return { token };
});

export const renameMachine = command(z.object({ id: z.string().max(64), name }), async (input) => {
	const user = requireUser();
	const machine = await rename(user.id, input.id, input.name);
	return { slug: machine.slug };
});

export const deleteMachine = command(z.string().max(64), async (id) => {
	const user = requireUser();
	await remove(user.id, id);
	dropLink(id);
});
