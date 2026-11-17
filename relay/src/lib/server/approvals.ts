/**
 * Approvals of sensitive actions. The daemon's guard parks the action and returns a review; the
 * relay records it here, shows it to the owner (chat panel, relay site) and, on approval, asks
 * the daemon to run exactly the parked action. The agent learns the outcome through
 * `browser_approval`; it can never approve anything itself (there is no tool for it).
 */
import { APPROVAL_TTL_MINUTES } from '$app/env/private';
import { and, desc, eq, lt } from 'drizzle-orm';
import type { ActionReview, ActResult } from 'protocol';
import { record } from '#lib/server/activity.ts';
import { db } from '#lib/server/db/index.ts';
import { approval, machine, type ApprovalStatus } from '#lib/server/db/schema/index.ts';
import { bus, daemonFor, notifyChanged } from '#lib/server/hub/core.ts';

export type ApprovalView = {
	id: string;
	machineId: string;
	status: ApprovalStatus;
	summary: string;
	reasons: string[];
	url: string;
	host: string;
	intent: string | null;
	clientName: string | null;
	createdAt: number;
	expiresAt: number;
	decidedVia: string | null;
	outcome: string | null;
	/** Present while pending (kept in memory only) */
	screenshot: string | null;
	box: ActionReview['box'];
};

type Memory = {
	/** Screenshots of pending reviews: large, short-lived, never stored */
	shots: Map<string, Pick<ActionReview, 'screenshot' | 'box'>>;
	/** Results of approved actions, until the agent collects them */
	results: Map<string, ActResult>;
};

const holder = globalThis as typeof globalThis & { __homebrowserApprovals?: Memory };
const memory = (holder.__homebrowserApprovals ??= { shots: new Map(), results: new Map() });

function toView(row: typeof approval.$inferSelect): ApprovalView {
	const shot = row.status === 'pending' ? memory.shots.get(row.id) : undefined;
	return {
		id: row.id,
		machineId: row.machineId,
		status: row.status,
		summary: row.summary,
		reasons: row.reasons,
		url: row.url,
		host: row.host,
		intent: row.intent,
		clientName: row.clientName,
		createdAt: row.createdAt.getTime(),
		expiresAt: row.expiresAt.getTime(),
		decidedVia: row.decidedVia,
		outcome: row.outcome,
		screenshot: shot?.screenshot ?? null,
		box: shot?.box ?? null
	};
}

export async function createApproval(input: {
	machineId: string;
	machineName: string;
	userId: string;
	pendingId: string;
	review: ActionReview;
	intent: string | null;
	clientName: string | null;
}): Promise<ApprovalView> {
	const [row] = await db
		.insert(approval)
		.values({
			machineId: input.machineId,
			pendingId: input.pendingId,
			summary: input.review.summary.slice(0, 300),
			reasons: input.review.reasons.slice(0, 10),
			url: input.review.url.slice(0, 2000),
			host: input.review.host,
			intent: input.intent?.slice(0, 500) ?? null,
			clientName: input.clientName,
			expiresAt: new Date(Date.now() + APPROVAL_TTL_MINUTES * 60_000)
		})
		.returning();
	memory.shots.set(row!.id, { screenshot: input.review.screenshot, box: input.review.box });
	await record({
		kind: 'approval',
		action: 'requested',
		detail: input.review.summary,
		outcome: 'pending',
		clientName: input.clientName,
		userId: input.userId,
		machineName: input.machineName
	});
	notifyChanged(input.machineId);
	return toView(row!);
}

/** The approval if it exists and belongs to one of the user's machines */
export async function getApproval(userId: string, id: string): Promise<ApprovalView | null> {
	await expireOld();
	const [row] = await db
		.select({ approval })
		.from(approval)
		.innerJoin(machine, eq(machine.id, approval.machineId))
		.where(and(eq(approval.id, id), eq(machine.userId, userId)))
		.limit(1);
	return row ? toView(row.approval) : null;
}

async function getById(id: string): Promise<ApprovalView | null> {
	const [row] = await db.select().from(approval).where(eq(approval.id, id)).limit(1);
	return row ? toView(row) : null;
}

/** The user's approvals across machines, newest first, with the machine name */
export async function listApprovals(userId: string, limit = 50) {
	await expireOld();
	const rows = await db
		.select({ approval, machineName: machine.name })
		.from(approval)
		.innerJoin(machine, eq(machine.id, approval.machineId))
		.where(eq(machine.userId, userId))
		.orderBy(desc(approval.createdAt))
		.limit(limit);
	return rows.map((row) => ({ ...toView(row.approval), machineName: row.machineName }));
}

export async function pendingApprovals(machineId: string): Promise<ApprovalView[]> {
	await expireOld();
	const rows = await db
		.select()
		.from(approval)
		.where(and(eq(approval.machineId, machineId), eq(approval.status, 'pending')))
		.orderBy(desc(approval.createdAt))
		.limit(20);
	return rows.map(toView);
}

/** The owner's decision. Approving runs the parked action in the daemon right away. */
export async function decideApproval(input: {
	userId: string;
	id: string;
	approve: boolean;
	via: 'chat' | 'web';
}): Promise<ApprovalView> {
	const owned = await getApproval(input.userId, input.id);
	if (!owned) throw new Error('Approval not found');
	// Claim the row atomically: two viewers clicking at once cannot both run the action
	const [claimed] = await db
		.update(approval)
		.set({
			status: input.approve ? 'approved' : 'rejected',
			decidedAt: new Date(),
			decidedVia: input.via
		})
		.where(and(eq(approval.id, input.id), eq(approval.status, 'pending')))
		.returning();
	if (!claimed) return (await getById(input.id))!;
	const daemon = daemonFor(claimed.machineId);
	memory.shots.delete(claimed.id);
	notifyChanged(claimed.machineId);

	if (!input.approve) {
		await daemon.call('discard', { pendingId: claimed.pendingId }).catch(() => {});
		await record({
			kind: 'approval',
			action: 'rejected',
			detail: claimed.summary,
			outcome: 'blocked',
			userId: input.userId
		});
		bus.emit(`approval:${claimed.id}`);
		return (await getById(claimed.id))!;
	}

	await record({
		kind: 'approval',
		action: 'approved',
		detail: `${claimed.summary} (${input.via})`,
		userId: input.userId
	});
	let status: ApprovalStatus = 'done';
	let outcome = 'The approved action ran.';
	try {
		const result = await daemon.call('confirm', { pendingId: claimed.pendingId });
		memory.results.set(claimed.id, result);
		if (result.status !== 'done') {
			status = 'failed';
			outcome = 'The page asked for something else; ask again.';
		}
	} catch (cause) {
		status = 'failed';
		outcome = cause instanceof Error ? cause.message : 'The action failed.';
	}
	await db.update(approval).set({ status, outcome }).where(eq(approval.id, claimed.id));
	notifyChanged(claimed.machineId);
	bus.emit(`approval:${claimed.id}`);
	return (await getById(claimed.id))!;
}

/** The result of an approved action, once (the agent collects it) */
export function takeResult(id: string): ActResult | null {
	const result = memory.results.get(id) ?? null;
	memory.results.delete(id);
	return result;
}

/** Waits until the approval leaves `pending`/`approved` (running) or the timeout passes */
export async function waitForApproval(
	userId: string,
	id: string,
	timeoutMs: number
): Promise<ApprovalView | null> {
	const settled = (view: ApprovalView | null) =>
		!view || (view.status !== 'pending' && view.status !== 'approved');
	const first = await getApproval(userId, id);
	if (settled(first)) return first;
	await new Promise<void>((resolve) => {
		const timer = setTimeout(
			done,
			Math.max(0, Math.min(timeoutMs, first!.expiresAt - Date.now() + 1000))
		);
		function done() {
			clearTimeout(timer);
			bus.off(`approval:${id}`, done);
			resolve();
		}
		bus.on(`approval:${id}`, done);
	});
	return getApproval(userId, id);
}

async function expireOld(): Promise<void> {
	const expired = await db
		.update(approval)
		.set({ status: 'expired', decidedAt: new Date() })
		.where(and(eq(approval.status, 'pending'), lt(approval.expiresAt, new Date())))
		.returning({ id: approval.id, pendingId: approval.pendingId, machineId: approval.machineId });
	for (const row of expired) {
		memory.shots.delete(row.id);
		await daemonFor(row.machineId)
			.call('discard', { pendingId: row.pendingId })
			.catch(() => {});
		bus.emit(`approval:${row.id}`);
		notifyChanged(row.machineId);
	}
}
