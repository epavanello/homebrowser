/**
 * The activity log: what the agent and the owner did, as one-line metadata. Never page
 * content, typed text or tokens.
 */
import { desc, eq, lt } from 'drizzle-orm';
import { db } from '#lib/server/db/index.ts';
import { activity, type ActivityKind } from '#lib/server/db/schema/index.ts';

const RETENTION_DAYS = 90;

export type ActivityInput = {
	kind: ActivityKind;
	/** The user the event belongs to (null: before sign-in, e.g. a wrong owner key) */
	userId?: string | null;
	machineName?: string | null;
	action: string;
	detail?: string;
	outcome?: 'ok' | 'error' | 'pending' | 'blocked';
	clientName?: string | null;
};

export async function record(input: ActivityInput): Promise<void> {
	try {
		await db.insert(activity).values({
			kind: input.kind,
			userId: input.userId ?? null,
			machineName: input.machineName ?? null,
			action: input.action,
			detail: (input.detail ?? '').slice(0, 300),
			outcome: input.outcome ?? 'ok',
			clientName: input.clientName ?? null
		});
	} catch (cause) {
		// The log must never break the action it describes
		console.error('[activity] write failed', cause instanceof Error ? cause.message : cause);
	}
}

export async function recentActivity(userId: string, limit = 200) {
	return db
		.select()
		.from(activity)
		.where(eq(activity.userId, userId))
		.orderBy(desc(activity.at))
		.limit(limit);
}

export async function pruneActivity(): Promise<void> {
	const cutoff = new Date(Date.now() - RETENTION_DAYS * 24 * 60 * 60_000);
	await db.delete(activity).where(lt(activity.at, cutoff));
}
