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
import { approval, type ApprovalStatus } from '#lib/server/db/schema/index.ts';
import { bus, daemon, notifyChanged } from '#lib/server/hub/core.ts';

export type ApprovalView = {
	id: string;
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
	pendingId: string;
	review: ActionReview;
	intent: string | null;
	clientName: string | null;
}): Promise<ApprovalView> {
	const [row] = await db
		.insert(approval)
		.values({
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
		clientName: input.clientName
	});
	notifyChanged();
	return toView(row!);
}

export async function getApproval(id: string): Promise<ApprovalView | null> {
	await expireOld();
	const [row] = await db.select().from(approval).where(eq(approval.id, id)).limit(1);
	return row ? toView(row) : null;
}

export async function listApprovals(limit = 50): Promise<ApprovalView[]> {
	await expireOld();
	const rows = await db.select().from(approval).orderBy(desc(approval.createdAt)).limit(limit);
	return rows.map(toView);
}

export async function pendingApprovals(): Promise<ApprovalView[]> {
	return (await listApprovals(20)).filter((item) => item.status === 'pending');
}

/** The owner's decision. Approving runs the parked action in the daemon right away. */
export async function decideApproval(input: {
	id: string;
	approve: boolean;
	via: 'chat' | 'web';
}): Promise<ApprovalView> {
	await expireOld();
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
	if (!claimed) {
		const current = await getApproval(input.id);
		if (!current) throw new Error('Approval not found');
		return current;
	}
	memory.shots.delete(claimed.id);
	notifyChanged();

	if (!input.approve) {
		await daemon.call('discard', { pendingId: claimed.pendingId }).catch(() => {});
		await record({
			kind: 'approval',
			action: 'rejected',
			detail: claimed.summary,
			outcome: 'blocked'
		});
		bus.emit(`approval:${claimed.id}`);
		return (await getApproval(claimed.id))!;
	}

	await record({
		kind: 'approval',
		action: 'approved',
		detail: `${claimed.summary} (${input.via})`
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
	notifyChanged();
	bus.emit(`approval:${claimed.id}`);
	return (await getApproval(claimed.id))!;
}

/** The result of an approved action, once (the agent collects it) */
export function takeResult(id: string): ActResult | null {
	const result = memory.results.get(id) ?? null;
	memory.results.delete(id);
	return result;
}

/** Waits until the approval leaves `pending`/`approved` (running) or the timeout passes */
export async function waitForApproval(id: string, timeoutMs: number): Promise<ApprovalView | null> {
	const settled = (view: ApprovalView | null) =>
		!view || (view.status !== 'pending' && view.status !== 'approved');
	const first = await getApproval(id);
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
	return getApproval(id);
}

async function expireOld(): Promise<void> {
	const expired = await db
		.update(approval)
		.set({ status: 'expired', decidedAt: new Date() })
		.where(and(eq(approval.status, 'pending'), lt(approval.expiresAt, new Date())))
		.returning({ id: approval.id, pendingId: approval.pendingId });
	for (const row of expired) {
		memory.shots.delete(row.id);
		await daemon.call('discard', { pendingId: row.pendingId }).catch(() => {});
		bus.emit(`approval:${row.id}`);
	}
	if (expired.length) notifyChanged();
}
