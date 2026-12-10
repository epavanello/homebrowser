/**
 * Runs scripts (plugins and one-off scripts) and bridges their `browser.op` calls to the daemon.
 *
 * A call the guard stops pauses the run: the approval is created exactly like an agent action's,
 * the runner stops the script, and the execution waits here (in memory) with the answers of the
 * calls made so far. `resume` waits for the owner's decision and runs the script again from the
 * start: calls before the paused one get their recorded answers (the browser is not touched
 * again), the paused one gets the outcome of the approval, later ones run live. A script that
 * takes a different path on the second run (it depends on time or randomness) is stopped.
 */
import type { ActResult, ScriptOp, ScriptOpResult } from 'protocol';
import { DECLARATIONS, fixLines } from './page-lib.ts';
import type { CallResponse, Runner, RunnerLimits, RunnerResult, ToolCall } from './runner.ts';

/** Operations that act on the page: they wait while the owner has the wheel */
const ACTING = new Set([
	'goto',
	'history',
	'press',
	'click',
	'fill',
	'type',
	'select',
	'hover',
	'wheel',
	'setInputFiles'
]);

/** Paused executions wait at most this long for an answer (beyond the approval's own TTL) */
const PAUSED_TTL_MS = 60 * 60_000;

/**
 * Scripts one account may run at the same time: the runner's slots (`RUNNER_MAX_CONCURRENT`)
 * are shared by everyone on the relay, so one person's agent cannot take them all.
 */
export const MAX_RUNS_PER_USER = 2;

export type ApprovalState = {
	status: 'pending' | 'approved' | 'rejected' | 'expired' | 'done' | 'failed';
	summary: string;
	outcome: string | null;
};

export type EngineDeps = {
	runner: () => Runner | null;
	limits: () => RunnerLimits;
	daemon: {
		op(
			machineId: string,
			params: { runId: string; hosts: string[]; op: ScriptOp }
		): Promise<ScriptOpResult>;
		end(machineId: string, runId: string): Promise<void>;
	};
	/** Why the agent side must wait (the owner is in control), or null */
	busy(machineId: string): Promise<string | null>;
	approvals: {
		create(
			execution: Execution,
			pending: Extract<ScriptOpResult, { status: 'needs_approval' }>
		): Promise<{ id: string; summary: string; reasons: string[] }>;
		wait(userId: string, id: string, timeoutMs: number): Promise<ApprovalState | null>;
		result(id: string): ActResult | null;
	};
};

export type Execution = {
	id: string;
	userId: string;
	machineId: string;
	machineName: string;
	clientName: string | null;
	/** `plugin x.timeline v3` or `script` (approvals and activity name it) */
	label: string;
	/** The plugin being run, by name (null for a one-off script) */
	plugin: string | null;
	/** The assembled script (library line + code) */
	code: string;
	hosts: string[];
	calls: Map<number, { args: string; response: CallResponse }>;
	paused: { seq: number; args: string; approvalId: string; summary: string } | null;
	/** The answer to give the paused call on the next run */
	resumeWith: CallResponse | null;
	url: string;
	createdAt: number;
	running: boolean;
};

export type Outcome =
	| { status: 'completed'; result: unknown; truncated: boolean; logs: string; warnings?: string }
	| { status: 'failed'; code: string; message: string; logs: string }
	| {
			status: 'paused';
			executionId: string;
			approval: { id: string; summary: string; reasons: string[] };
			logs: string;
	  }
	/** `resume` while the owner has not decided yet */
	| { status: 'waiting'; executionId: string; approvalId: string; summary: string }
	| { status: 'unavailable'; message: string };

export type StartInput = Omit<
	Execution,
	'id' | 'calls' | 'paused' | 'resumeWith' | 'url' | 'createdAt' | 'running'
>;

export function createEngine(deps: EngineDeps) {
	const executions = new Map<string, Execution>();
	const runningPerUser = new Map<string, number>();

	const sweep = () => {
		for (const execution of executions.values()) {
			if (!execution.running && Date.now() - execution.createdAt > PAUSED_TTL_MS) {
				executions.delete(execution.id);
				void deps.daemon.end(execution.machineId, execution.id).catch(() => {});
			}
		}
	};

	async function onCall(execution: Execution, call: ToolCall): Promise<CallResponse> {
		if (call.path !== 'browser.op') {
			return { kind: 'error', code: 'unknown_tool', message: `${call.path} does not exist.` };
		}
		const args = JSON.stringify(call.args ?? null);
		const drift: CallResponse = {
			kind: 'error',
			code: 'replay_mismatch',
			message:
				'After the approval the script took a different path than before (it must not depend on time or randomness). Run it again.'
		};

		const cached = execution.calls.get(call.seq);
		if (cached) return cached.args === args ? cached.response : drift;

		if (execution.paused && call.seq === execution.paused.seq) {
			if (execution.paused.args !== args || !execution.resumeWith) return drift;
			const response = execution.resumeWith;
			execution.calls.set(call.seq, { args, response });
			execution.paused = null;
			execution.resumeWith = null;
			return response;
		}

		const op = call.args as ScriptOp;
		if (!op || typeof op !== 'object' || typeof op.op !== 'string') {
			return { kind: 'error', code: 'BAD_INPUT', message: 'Invalid browser operation.' };
		}
		if (ACTING.has(op.op)) {
			const busy = await deps.busy(execution.machineId);
			if (busy) return { kind: 'error', code: 'BUSY', message: busy };
		}

		let response: CallResponse;
		try {
			const result = await deps.daemon.op(execution.machineId, {
				runId: execution.id,
				hosts: execution.hosts,
				op
			});
			if (result.status === 'needs_approval') {
				const approval = await deps.approvals.create(execution, result);
				execution.paused = {
					seq: call.seq,
					args,
					approvalId: approval.id,
					summary: approval.summary
				};
				pendingApprovals.set(execution.id, approval);
				return { kind: 'pause' };
			}
			if (result.status === 'blocked') {
				response = {
					kind: 'error',
					code: 'blocked',
					message: `${result.reason} The agent can ask the owner with browser_handoff.`
				};
			} else {
				execution.url = result.url;
				response = { kind: 'result', value: { value: result.value, url: result.url } };
			}
		} catch (cause) {
			const code =
				cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : 'error';
			response = {
				kind: 'error',
				code,
				message: cause instanceof Error ? cause.message : 'The browser call failed.'
			};
		}
		execution.calls.set(call.seq, { args, response });
		return response;
	}

	/** Approvals created by the last run of each execution, for the paused outcome */
	const pendingApprovals = new Map<string, { id: string; summary: string; reasons: string[] }>();

	async function drive(execution: Execution): Promise<Outcome> {
		const runner = deps.runner();
		if (!runner) {
			return {
				status: 'unavailable',
				message: 'Plugins are not set up on this relay (no script runner: RUNNER_URL).'
			};
		}
		const active = runningPerUser.get(execution.userId) ?? 0;
		if (active >= MAX_RUNS_PER_USER) {
			return {
				status: 'unavailable',
				message: `${MAX_RUNS_PER_USER} scripts are already running for this account. Wait for one to finish, then try again.`
			};
		}
		runningPerUser.set(execution.userId, active + 1);
		execution.running = true;
		let result: RunnerResult;
		try {
			result = await runner.run(
				{
					executionId: execution.id,
					code: execution.code,
					declarations: DECLARATIONS,
					limits: deps.limits()
				},
				(call) => onCall(execution, call)
			);
		} finally {
			execution.running = false;
			const left = (runningPerUser.get(execution.userId) ?? 1) - 1;
			if (left > 0) runningPerUser.set(execution.userId, left);
			else runningPerUser.delete(execution.userId);
		}
		const logs = fixLines(result.logs ?? '');

		if (result.status === 'paused' && execution.paused) {
			execution.createdAt = Date.now();
			executions.set(execution.id, execution);
			const approval = pendingApprovals.get(execution.id)!;
			pendingApprovals.delete(execution.id);
			return { status: 'paused', executionId: execution.id, approval, logs };
		}
		executions.delete(execution.id);
		pendingApprovals.delete(execution.id);
		await deps.daemon.end(execution.machineId, execution.id).catch(() => {});
		if (result.status === 'completed') {
			return {
				status: 'completed',
				result: result.result,
				truncated: result.truncated,
				logs,
				...(result.warnings ? { warnings: fixLines(result.warnings) } : {})
			};
		}
		if (result.status === 'failed') {
			return { status: 'failed', code: result.code, message: fixLines(result.message), logs };
		}
		return { status: 'failed', code: 'internal', message: 'The run paused unexpectedly.', logs };
	}

	return {
		start(input: StartInput): Promise<Outcome> {
			sweep();
			const execution: Execution = {
				...input,
				id: crypto.randomUUID(),
				calls: new Map(),
				paused: null,
				resumeWith: null,
				url: 'about:blank',
				createdAt: Date.now(),
				running: false
			};
			return drive(execution);
		},

		/** Waits up to `waitMs` for the owner's decision on a paused run, then continues it */
		async resume(userId: string, executionId: string, waitMs: number): Promise<Outcome> {
			sweep();
			const execution = executions.get(executionId);
			if (!execution || execution.userId !== userId || !execution.paused) {
				return {
					status: 'unavailable',
					message:
						'No paused run with this id (it finished, expired or the relay restarted). Run the script or plugin again.'
				};
			}
			if (execution.running) {
				return { status: 'unavailable', message: 'This run is already being resumed.' };
			}
			const { approvalId, summary } = execution.paused;
			const view = await deps.approvals.wait(userId, approvalId, waitMs);
			if (!view || view.status === 'pending' || view.status === 'approved') {
				return { status: 'waiting', executionId, approvalId, summary };
			}
			switch (view.status) {
				case 'done': {
					const result = deps.approvals.result(approvalId);
					const url = result?.status === 'done' && result.page ? result.page.url : execution.url;
					execution.resumeWith = { kind: 'result', value: { value: null, url } };
					break;
				}
				case 'rejected':
					execution.resumeWith = {
						kind: 'error',
						code: 'approval_rejected',
						message: `The owner rejected: ${view.summary}. Do not retry it; ask them what to do instead.`
					};
					break;
				case 'expired':
					execution.resumeWith = {
						kind: 'error',
						code: 'approval_expired',
						message: `Nobody answered the approval for: ${view.summary}.`
					};
					break;
				case 'failed':
					execution.resumeWith = {
						kind: 'error',
						code: 'approval_failed',
						message: `Approved, but it did not complete: ${view.outcome ?? 'unknown error'}.`
					};
					break;
			}
			return drive(execution);
		},

		/** For tests */
		get size() {
			return executions.size;
		}
	};
}

export type Engine = ReturnType<typeof createEngine>;
