/**
 * The execution engine wired to the real relay: the runner from the environment, the daemon
 * links, the owner's approvals and the busy check. One engine per process (paused runs live in
 * its memory).
 */
import {
	RUNNER_SHARED_SECRET,
	RUNNER_URL,
	SCRIPT_MAX_CALLS,
	SCRIPT_TIMEOUT_SECONDS
} from '$app/env/private';
import { createApproval, takeResult, waitForApproval } from '#lib/server/approvals.ts';
import { busyReason } from '#lib/server/busy.ts';
import { daemonFor } from '#lib/server/hub/index.ts';
import { createEngine, type Engine } from './executions.ts';
import { createRunner, type Runner } from './runner.ts';

let runner: Runner | null = null;

const holder = globalThis as typeof globalThis & { __homebrowserScripts?: Engine };

export const engine: Engine = (holder.__homebrowserScripts ??= createEngine({
	runner: () => {
		if (!RUNNER_URL || !RUNNER_SHARED_SECRET) return null;
		runner ??= createRunner({ url: RUNNER_URL, secret: RUNNER_SHARED_SECRET });
		return runner;
	},
	limits: () => ({
		timeoutMs: SCRIPT_TIMEOUT_SECONDS * 1000,
		maxToolCalls: SCRIPT_MAX_CALLS,
		maxOutputBytes: 100 * 1024,
		memoryMb: 128
	}),
	daemon: {
		op: (machineId, params) => daemonFor(machineId).call('script.op', params),
		end: async (machineId, runId) => {
			await daemonFor(machineId).call('script.end', { runId });
		}
	},
	busy: busyReason,
	approvals: {
		create: (execution, pending) =>
			createApproval({
				machineId: execution.machineId,
				machineName: execution.machineName,
				userId: execution.userId,
				pendingId: pending.pendingId,
				review: pending.review,
				intent: `Step of ${execution.label}`,
				clientName: execution.clientName
			}),
		wait: waitForApproval,
		result: takeResult
	}
}));

export const scriptsConfigured = () => Boolean(RUNNER_URL && RUNNER_SHARED_SECRET);
