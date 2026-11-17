/**
 * Handoffs: the agent asks the owner to take the wheel of one machine (log in, solve a captcha,
 * pay). While one is open the agent cannot act on that machine; the owner hands control back
 * from the live view, with an optional note for the agent.
 */
import { and, desc, eq } from 'drizzle-orm';
import { record } from '#lib/server/activity.ts';
import { db } from '#lib/server/db/index.ts';
import { handoff, type HandoffStatus } from '#lib/server/db/schema/index.ts';
import { bus, notifyChanged } from '#lib/server/hub/core.ts';

/** An open handoff nobody answers is closed after this long */
const HANDOFF_TTL_MS = 60 * 60_000;

export type HandoffView = {
	id: string;
	machineId: string;
	status: HandoffStatus;
	reason: string;
	clientName: string | null;
	createdAt: number;
	closedAt: number | null;
	note: string | null;
};

const toView = (row: typeof handoff.$inferSelect): HandoffView => ({
	id: row.id,
	machineId: row.machineId,
	status: row.status,
	reason: row.reason,
	clientName: row.clientName,
	createdAt: row.createdAt.getTime(),
	closedAt: row.closedAt?.getTime() ?? null,
	note: row.note
});

/** Opens a handoff on the machine, or returns the one already open there */
export async function openHandoff(input: {
	machineId: string;
	userId: string;
	machineName: string;
	reason: string;
	clientName: string | null;
}): Promise<HandoffView> {
	const current = await currentHandoff(input.machineId);
	if (current) return current;
	const [row] = await db
		.insert(handoff)
		.values({
			machineId: input.machineId,
			reason: input.reason.slice(0, 500),
			clientName: input.clientName
		})
		.returning();
	await record({
		kind: 'handoff',
		action: 'opened',
		detail: input.reason,
		outcome: 'pending',
		clientName: input.clientName,
		userId: input.userId,
		machineName: input.machineName
	});
	notifyChanged(input.machineId);
	return toView(row!);
}

export async function currentHandoff(machineId: string): Promise<HandoffView | null> {
	const [row] = await db
		.select()
		.from(handoff)
		.where(and(eq(handoff.machineId, machineId), eq(handoff.status, 'open')))
		.orderBy(desc(handoff.createdAt))
		.limit(1);
	if (!row) return null;
	if (Date.now() - row.createdAt.getTime() > HANDOFF_TTL_MS) {
		await closeHandoff({ machineId, id: row.id, status: 'expired', note: null });
		return null;
	}
	return toView(row);
}

export async function getHandoff(machineId: string, id: string): Promise<HandoffView | null> {
	const [row] = await db
		.select()
		.from(handoff)
		.where(and(eq(handoff.id, id), eq(handoff.machineId, machineId)))
		.limit(1);
	return row ? toView(row) : null;
}

/** Closes a handoff of this machine (the viewer's machine: a grant never reaches another one) */
export async function closeHandoff(input: {
	machineId: string;
	id: string;
	status: Exclude<HandoffStatus, 'open'>;
	note: string | null;
	userId?: string;
}): Promise<HandoffView | null> {
	const [row] = await db
		.update(handoff)
		.set({ status: input.status, closedAt: new Date(), note: input.note?.slice(0, 1000) ?? null })
		.where(
			and(
				eq(handoff.id, input.id),
				eq(handoff.machineId, input.machineId),
				eq(handoff.status, 'open')
			)
		)
		.returning();
	if (!row) return null;
	await record({ kind: 'handoff', action: input.status, detail: row.reason, userId: input.userId });
	notifyChanged(input.machineId);
	bus.emit(`handoff:${row.id}`);
	return toView(row);
}

export async function waitForHandoff(
	machineId: string,
	id: string,
	timeoutMs: number
): Promise<HandoffView | null> {
	const first = await getHandoff(machineId, id);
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
	return getHandoff(machineId, id);
}
