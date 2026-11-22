/**
 * Whether agent-side actions on a machine must wait: the owner holds the wheel (an open handoff,
 * or they touched the live view moments ago). Reads never wait.
 */
import { currentHandoff } from '#lib/server/handoffs.ts';
import { humanControlRemainingMs } from '#lib/server/hub/index.ts';

export async function busyReason(machineId: string): Promise<string | null> {
	const handoff = await currentHandoff(machineId);
	if (handoff) {
		return `The owner is working in the browser (handoff: "${handoff.reason}"). Call browser_handoff to wait until they hand control back.`;
	}
	const remaining = humanControlRemainingMs(machineId);
	if (remaining > 0) {
		return `The owner is using the browser right now. Wait ${Math.ceil(remaining / 1000)} s, take a new view with browser_snapshot (the page may have changed) and try again.`;
	}
	return null;
}
