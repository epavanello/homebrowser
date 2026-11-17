/**
 * Machines: the user's home browsers (one daemon each). Toolkien's workspaces, applied to
 * daemons: every MCP client works on one active machine, chosen on the consent screen and
 * switched only with the human's confirmation (`machine_switch`, Settings).
 *
 * A machine authenticates its daemon with a random token, shown once and stored as SHA-256.
 */
import { createHash, randomBytes } from 'node:crypto';
import { error } from '@sveltejs/kit';
import { and, asc, eq } from 'drizzle-orm';
import { record } from '#lib/server/activity.ts';
import { db } from '#lib/server/db/index.ts';
import { machine, mcpActiveMachine } from '#lib/server/db/schema/index.ts';

export type Machine = {
	id: string;
	userId: string;
	name: string;
	slug: string;
	tokenHint: string;
	createdAt: Date;
	lastConnectedAt: Date | null;
	browser: string | null;
};

const MAX_MACHINES = 20;

const hashToken = (token: string) => createHash('sha256').update(token).digest('base64url');

/** `hb_` + 32 random bytes: recognisable in a `.env`, never guessable */
const newToken = () => `hb_${randomBytes(32).toString('base64url')}`;

const toMachine = (row: typeof machine.$inferSelect): Machine => ({
	id: row.id,
	userId: row.userId,
	name: row.name,
	slug: row.slug,
	tokenHint: row.tokenHint,
	createdAt: row.createdAt,
	lastConnectedAt: row.lastConnectedAt,
	browser: row.browser
});

/** `Raspberry Pi di casa` → `raspberry-pi-di-casa` */
export function slugify(name: string): string {
	return (
		name
			.normalize('NFD')
			.replace(/\p{Diacritic}/gu, '')
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, '-')
			.replace(/^-+|-+$/g, '')
			.slice(0, 40) || 'machine'
	);
}

export const label = (item: Pick<Machine, 'name' | 'slug'>) => `${item.name} (${item.slug})`;

export async function listMachines(userId: string): Promise<Machine[]> {
	const rows = await db
		.select()
		.from(machine)
		.where(eq(machine.userId, userId))
		.orderBy(asc(machine.createdAt));
	return rows.map(toMachine);
}

export async function getMachine(userId: string, idOrSlug: string): Promise<Machine | null> {
	const rows = await listMachines(userId);
	return rows.find((item) => item.id === idOrSlug || item.slug === idOrSlug) ?? null;
}

/** The machine a daemon token belongs to (daemon handshake) */
export async function machineForToken(token: string): Promise<Machine | null> {
	if (!token.startsWith('hb_') || token.length < 20) return null;
	const [row] = await db
		.select()
		.from(machine)
		.where(eq(machine.tokenHash, hashToken(token)))
		.limit(1);
	return row ? toMachine(row) : null;
}

async function uniqueSlug(userId: string, name: string, exceptId?: string): Promise<string> {
	const taken = new Set(
		(await listMachines(userId)).filter((item) => item.id !== exceptId).map((item) => item.slug)
	);
	const base = slugify(name);
	let slug = base;
	for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
	return slug;
}

/** Creates a machine; the token is returned once and never again */
export async function createMachine(
	userId: string,
	name: string
): Promise<{ machine: Machine; token: string }> {
	const existing = await listMachines(userId);
	if (existing.length >= MAX_MACHINES) {
		error(400, `At most ${MAX_MACHINES} machines per account.`, { code: 'INVALID_INPUT' });
	}
	const token = newToken();
	const [row] = await db
		.insert(machine)
		.values({
			userId,
			name: name.trim(),
			slug: await uniqueSlug(userId, name),
			tokenHash: hashToken(token),
			tokenHint: token.slice(-4)
		})
		.returning();
	await record({
		kind: 'machine',
		action: 'created',
		detail: row!.name,
		userId,
		machineName: row!.name
	});
	return { machine: toMachine(row!), token };
}

/** A new token for the daemon; the old one stops working (its daemon is disconnected) */
export async function rotateToken(userId: string, machineId: string): Promise<string> {
	const token = newToken();
	const [row] = await db
		.update(machine)
		.set({ tokenHash: hashToken(token), tokenHint: token.slice(-4) })
		.where(and(eq(machine.id, machineId), eq(machine.userId, userId)))
		.returning();
	if (!row) error(404, 'Machine not found.', { code: 'NOT_FOUND' });
	await record({
		kind: 'machine',
		action: 'token_rotated',
		detail: row.name,
		userId,
		machineName: row.name
	});
	return token;
}

export async function renameMachine(
	userId: string,
	machineId: string,
	name: string
): Promise<Machine> {
	const [row] = await db
		.update(machine)
		.set({ name: name.trim(), slug: await uniqueSlug(userId, name, machineId) })
		.where(and(eq(machine.id, machineId), eq(machine.userId, userId)))
		.returning();
	if (!row) error(404, 'Machine not found.', { code: 'NOT_FOUND' });
	return toMachine(row);
}

export async function deleteMachine(userId: string, machineId: string): Promise<Machine> {
	const [row] = await db
		.delete(machine)
		.where(and(eq(machine.id, machineId), eq(machine.userId, userId)))
		.returning();
	if (!row) error(404, 'Machine not found.', { code: 'NOT_FOUND' });
	await record({
		kind: 'machine',
		action: 'deleted',
		detail: row.name,
		userId,
		machineName: row.name
	});
	return toMachine(row);
}

export async function markConnected(machineId: string, browser: string | null): Promise<void> {
	await db
		.update(machine)
		.set({ lastConnectedAt: new Date(), ...(browser ? { browser } : {}) })
		.where(eq(machine.id, machineId));
}

/** The active machine of a client: its stored choice, else the user's first machine */
export async function getActiveMachine(userId: string, clientId: string): Promise<Machine | null> {
	const [row] = await db
		.select({ machineId: mcpActiveMachine.machineId })
		.from(mcpActiveMachine)
		.where(and(eq(mcpActiveMachine.userId, userId), eq(mcpActiveMachine.clientId, clientId)))
		.limit(1);
	const machines = await listMachines(userId);
	return machines.find((item) => item.id === row?.machineId) ?? machines[0] ?? null;
}

/**
 * Stores the choice. Callers must hold the human's explicit confirmation (consent screen,
 * confirmed `machine_switch`, Settings) and record the activity.
 */
export async function setActiveMachine(
	userId: string,
	clientId: string,
	machineId: string
): Promise<Machine> {
	const target = await getMachine(userId, machineId);
	if (!target) error(404, 'Machine not found.', { code: 'NOT_FOUND' });
	await db
		.insert(mcpActiveMachine)
		.values({ userId, clientId, machineId: target.id })
		.onConflictDoUpdate({
			target: [mcpActiveMachine.userId, mcpActiveMachine.clientId],
			set: { machineId: target.id, updatedAt: new Date() }
		});
	return target;
}
