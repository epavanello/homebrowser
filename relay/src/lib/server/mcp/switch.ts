/**
 * Changing the machine an MCP client drives. The approval is the tool call itself: the client
 * (or Toolkien, when this server is one of its connectors) asks the human before running
 * `machine_switch`, so there is no second confirmation here. Every switch is logged.
 */
import { record } from '#lib/server/activity.ts';
import { setActiveMachine, type Machine } from '#lib/server/machines.ts';

type Subject = { userId: string; clientId: string; clientName: string | null };

export async function applySwitch(
	subject: Subject,
	toMachineId: string,
	channel: 'consent' | 'mcp'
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
