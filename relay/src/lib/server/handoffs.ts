/**
 * Handoffs: the agent asks the owner to take the wheel (log in, solve a captcha, pay). While
 * one is open the agent cannot act; the owner hands control back from the live view, with an
 * optional note for the agent.
 */
import { desc, eq } from 'drizzle-orm';
import { record } from '#lib/server/activity.ts';
import { db } from '#lib/server/db/index.ts';
import { handoff, type HandoffStatus } from '#lib/server/db/schema/index.ts';
import { bus, notifyChanged } from '#lib/server/hub/core.ts';

/** An open handoff nobody answers is closed after this long */
const HANDOFF_TTL_MS = 60 * 60_000;

export type HandoffView = {
	id: string;
	status: HandoffStatus;
	reason: string;
	clientName: string | null;
	createdAt: number;
	closedAt: number | null;
	note: string | null;
};

const toView = (row: typeof handoff.$inferSelect): HandoffView => ({
	id: row.id,
	status: row.status,
	reason: row.reason,
	clientName: row.clientName,
	createdAt: row.createdAt.getTime(),
	closedAt: row.closedAt?.getTime() ?? null,
	note: row.note
});

export async function openHandoff(input: {
	reason: string;
	clientName: string | null;
}): Promise<HandoffView> {
	const current = await currentHandoff();
	// The same request again (the agent retried) keeps the open one
	if (current && current.reason === input.reason) return current;
	if (current) await closeHandoff({ id: current.id, status: 'cancelled', note: null });
	const [row] = await db
		.insert(handoff)
		.values({ reason: input.reason.slice(0, 500), clientName: input.clientName })
		.returning();
	await record({
		kind: 'handoff',
		action: 'opened',
		detail: input.reason,
		outcome: 'pending',
		clientName: input.clientName
	});
	notifyChanged();
	return toView(row!);
}

export async function currentHandoff(): Promise<HandoffView | null> {
	const [row] = await db
		.select()
		.from(handoff)
		.where(eq(handoff.status, 'open'))
		.orderBy(desc(handoff.createdAt))
		.limit(1);
	if (!row) return null;
	if (Date.now() - row.createdAt.getTime() > HANDOFF_TTL_MS) {
		await closeHandoff({ id: row.id, status: 'expired', note: null });
		return null;
	}
	return toView(row);
}

export async function getHandoff(id: string): Promise<HandoffView | null> {
	const [row] = await db.select().from(handoff).where(eq(handoff.id, id)).limit(1);
	return row ? toView(row) : null;
}

export async function closeHandoff(input: {
	id: string;
	status: Exclude<HandoffStatus, 'open'>;
	note: string | null;
}): Promise<HandoffView | null> {
	const [row] = await db
		.update(handoff)
		.set({ status: input.status, closedAt: new Date(), note: input.note?.slice(0, 1000) ?? null })
		.where(eq(handoff.id, input.id))
		.returning();
	if (!row) return null;
	await record({ kind: 'handoff', action: input.status, detail: row.reason });
	notifyChanged();
	bus.emit(`handoff:${row.id}`);
	return toView(row);
}

export async function waitForHandoff(id: string, timeoutMs: number): Promise<HandoffView | null> {
	const first = await getHandoff(id);
	if (!first || first.status !== 'open') return first;
	await new Promise<void>((resolve) => {
		const timer = setTimeout(done, timeoutMs);
		function done() {
			clearTimeout(timer);
			bus.off(`handoff:${id}`, done);
			resolve();
		}
		bus.on(`handoff:${id}`, done);
	});
	return getHandoff(id);
}
