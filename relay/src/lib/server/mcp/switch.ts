/**
 * Machine switches (Toolkien's workspace switches): pending requests for the confirmation page
 * (`/consent?switch=<id>`) and applying a confirmed switch. Pending requests live in memory on
 * purpose: one instance, ten-minute lifetime; losing them on restart only means asking again.
 */
import { record } from '#lib/server/activity.ts';
import { getMachine, setActiveMachine, type Machine } from '#lib/server/machines.ts';

export const SWITCH_REQUEST_TTL_MS = 10 * 60_000;

export type SwitchChannel = 'elicitation_form' | 'link' | 'consent' | 'settings';

export type PendingSwitch = {
	id: string;
	userId: string;
	clientId: string;
	clientName: string | null;
	fromMachineId: string | null;
	toMachineId: string;
	status: 'pending' | 'confirmed' | 'rejected';
	expiresAt: Date;
};

const holder = globalThis as typeof globalThis & {
	__homebrowserSwitches?: Map<string, PendingSwitch>;
};
const requests = (holder.__homebrowserSwitches ??= new Map());

function sweep(now: number) {
	for (const [id, request] of requests) if (request.expiresAt.getTime() <= now) requests.delete(id);
}

export function createSwitchRequest(
	input: Omit<PendingSwitch, 'id' | 'status' | 'expiresAt'>,
	now = Date.now()
): PendingSwitch {
	sweep(now);
	const request: PendingSwitch = {
		...input,
		id: crypto.randomUUID(),
		status: 'pending',
		expiresAt: new Date(now + SWITCH_REQUEST_TTL_MS)
	};
	requests.set(request.id, request);
	return request;
}

/** The request if it exists, belongs to `userId` and has not expired */
export function getSwitchRequest(
	id: string,
	userId: string,
	now = Date.now()
): PendingSwitch | null {
	const request = requests.get(id);
	if (!request || request.userId !== userId) return null;
	if (request.expiresAt.getTime() <= now) {
		requests.delete(id);
		return null;
	}
	return request;
}

type Subject = { userId: string; clientId: string; clientName: string | null };

/** Callers hold the human's explicit confirmation; every switch is logged */
export async function applySwitch(
	subject: Subject,
	toMachineId: string,
	channel: SwitchChannel
): Promise<Machine> {
	const target = await setActiveMachine(subject.userId, subject.clientId, toMachineId);
	await record({
		kind: 'machine',
		action: 'switched',
		detail: `${subject.clientName ?? 'A client'} now uses ${target.name} (${channel})`,
		userId: subject.userId,
		clientName: subject.clientName,
		machineName: target.name
	});
	return target;
}

/** The human answered on the confirmation page; `null` when not found, expired or settled */
export async function decideSwitchRequest(input: {
	requestId: string;
	userId: string;
	confirm: boolean;
}): Promise<PendingSwitch | null> {
	const request = getSwitchRequest(input.requestId, input.userId);
	if (!request || request.status !== 'pending') return null;
	request.status = input.confirm ? 'confirmed' : 'rejected';
	try {
		if (input.confirm) await applySwitch(request, request.toMachineId, 'link');
		else {
			const target = await getMachine(request.userId, request.toMachineId);
			await record({
				kind: 'machine',
				action: 'switch_refused',
				detail: `${request.clientName ?? 'A client'} stays off ${target?.name ?? 'the machine'}`,
				userId: request.userId,
				clientName: request.clientName,
				outcome: 'blocked'
			});
		}
	} catch (cause) {
		request.status = 'pending';
		throw cause;
	}
	return request;
}
