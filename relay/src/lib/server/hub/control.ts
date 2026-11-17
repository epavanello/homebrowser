/**
 * Who has the wheel. The owner always wins: while a handoff is open, or for a few seconds after
 * the owner last touched the live view, agent actions wait (reads still work).
 */
import { HUMAN_CONTROL_SECONDS } from '$app/env/private';
import { core } from './core.ts';

export function markHumanInput(): void {
	core.lastHumanInputAt = Date.now();
}

/** Milliseconds until the agent may act again (0 = now) */
export function humanControlRemainingMs(): number {
	const until = core.lastHumanInputAt + HUMAN_CONTROL_SECONDS * 1000;
	return Math.max(0, until - Date.now());
}
