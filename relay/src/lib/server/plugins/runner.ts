/**
 * Client of the script runner: a separate container (`compose.relay.yml`) that type-checks and
 * runs each script in a fresh `deno run` with no permission at all (no network, files or env).
 * The script reaches the browser only through `browser.op(…)` calls, which the runner relays
 * here one at a time (`onCall`); the relay forwards them to the daemon.
 *
 * Wire protocol (the runner's `src/protocol.ts`): one WebSocket per run on `GET /run`, bearer
 * secret on the upgrade, JSON frames.
 *   relay → runner  { type: 'job', job } · { type: 'tool_result', seq, response } ·
 *                   { type: 'pause', seq } · { type: 'cancel' }
 *   runner → relay  { type: 'tool_call', seq, path, args } · { type: 'result', result }
 * `seq` counts calls from 1 in call order; calls are answered in order, so a `pause` at seq N
 * means no later call was made. A resumed run replays the script and answers seq < N from cache.
 */
import WebSocket from 'ws';

export type RunnerLimits = {
	timeoutMs: number;
	maxToolCalls: number;
	maxOutputBytes: number;
	memoryMb: number;
};

export type RunnerJob = {
	executionId: string;
	code: string;
	declarations: string;
	limits: RunnerLimits;
};

export type ToolCall = { seq: number; path: string; args: unknown };

export type CallResponse =
	| { kind: 'result'; value: unknown }
	| { kind: 'error'; code: string; message: string }
	/** The call needs the owner: the runner stops the script, `run` resolves `paused` */
	| { kind: 'pause' };

export type RunnerResult = (
	| { status: 'completed'; result: unknown; logs: string; truncated: boolean }
	| { status: 'failed'; code: string; message: string; logs: string }
	| { status: 'paused'; atSeq: number; logs: string }
) & { warnings?: string };

export type Runner = {
	run(job: RunnerJob, onCall: (call: ToolCall) => Promise<CallResponse>): Promise<RunnerResult>;
};

const failed = (code: string, message: string): RunnerResult => ({
	status: 'failed',
	code,
	message,
	logs: ''
});

/** Time on top of the script's limit for the type check and the process start */
const GRACE_MS = 30_000;

export function createRunner(endpoint: { url: string; secret: string }): Runner {
	const socketUrl = `${endpoint.url.replace(/\/+$/, '').replace(/^http/, 'ws')}/run`;

	function run(
		job: RunnerJob,
		onCall: (call: ToolCall) => Promise<CallResponse>
	): Promise<RunnerResult> {
		return new Promise((resolve) => {
			let settled = false;
			let paused = false;
			let queue: Promise<void> = Promise.resolve();
			const socket = new WebSocket(socketUrl, {
				headers: { authorization: `Bearer ${endpoint.secret}` },
				handshakeTimeout: 10_000,
				maxPayload: 16 * 1024 * 1024
			});
			const send = (frame: unknown) => {
				if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(frame));
			};
			const finish = (result: RunnerResult) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				socket.close();
				resolve(result);
			};
			const timer = setTimeout(
				() =>
					finish(failed('timeout', `The script exceeded its ${job.limits.timeoutMs} ms limit.`)),
				job.limits.timeoutMs + GRACE_MS
			);

			const answer = async (call: ToolCall) => {
				if (settled || paused) return;
				let response: CallResponse;
				try {
					response = await onCall(call);
				} catch {
					response = { kind: 'error', code: 'internal_error', message: 'The call failed.' };
				}
				if (settled) return;
				if (response.kind === 'pause') {
					paused = true;
					send({ type: 'pause', seq: call.seq });
				} else {
					send({ type: 'tool_result', seq: call.seq, response });
				}
			};

			socket.on('open', () => send({ type: 'job', job }));
			socket.on('message', (data) => {
				let frame: { type?: string; seq?: number; path?: string; args?: unknown; result?: unknown };
				try {
					frame = JSON.parse(String(data));
				} catch {
					return finish(failed('runner_unavailable', 'Invalid message from the script runner.'));
				}
				if (frame.type === 'result') return finish(frame.result as RunnerResult);
				if (frame.type === 'tool_call' && typeof frame.seq === 'number') {
					const call = { seq: frame.seq, path: String(frame.path), args: frame.args };
					queue = queue.then(() => answer(call));
				}
			});
			socket.on('error', () =>
				finish(failed('runner_unavailable', 'The script runner is not reachable.'))
			);
			socket.on('close', () =>
				finish(failed('runner_unavailable', 'The connection to the script runner was lost.'))
			);
		});
	}

	return { run };
}
