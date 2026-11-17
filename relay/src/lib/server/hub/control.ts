/**
 * Who has the wheel. The owner always wins: while a handoff is open, or for a few seconds after
 * the owner last touched the live view of a machine, agent actions on it wait (reads still work).
 */
import { HUMAN_CONTROL_SECONDS } from '$app/env/private';
import { core } from './core.ts';

export function markHumanInput(machineId: string): void {
	core.lastHumanInputAt.set(machineId, Date.now());
}

/** Milliseconds until the agent may act again on this machine (0 = now) */
export function humanControlRemainingMs(machineId: string): number {
	const until = (core.lastHumanInputAt.get(machineId) ?? 0) + HUMAN_CONTROL_SECONDS * 1000;
	return Math.max(0, until - Date.now());
}
