/**
 * Browser side of the live view: one WebSocket per viewer, opened with a single-use grant URL
 * (`getSocketUrl` asks for a fresh one on every (re)connection). Frames are decoded off the
 * main thread (`createImageBitmap`) and stale ones dropped. Agent-view requests are answered
 * by id (`agentView`).
 */
import { decodeFrame, type FrameHeader, type HumanInput } from 'protocol';
import type {
	AgentViewApproved,
	AgentViewReply,
	AgentViewRequest,
	LiveFields,
	LiveLink,
	LiveNotice,
	LiveState,
	ViewerMessage
} from './types.ts';

/** An agent-view request that failed: the daemon's error code (`STALE_REF`, …) and message */
export class AgentViewFailure extends Error {
	readonly code: string;
	constructor(code: string, message: string) {
		super(message);
		this.code = code;
	}
}

/** Agent-view answers never take longer than an RPC (plus the relay's own work) */
const AGENT_VIEW_TIMEOUT_MS = 75_000;

export type LiveFrame = { bitmap: ImageBitmap; header: FrameHeader };
export type ConnectionStatus = 'connecting' | 'open' | 'closed';

type Handlers = {
	onFrame: (frame: LiveFrame) => void;
	onState: (state: LiveState) => void;
	onNotice: (notice: LiveNotice) => void;
	onFields: (fields: LiveFields['fields']) => void;
	onLink?: (url: LiveLink['url']) => void;
	onStatus: (status: ConnectionStatus) => void;
	onApproved?: (message: AgentViewApproved) => void;
};

type Waiting = {
	resolve: (value: unknown) => void;
	reject: (error: Error) => void;
	timer: ReturnType<typeof setTimeout>;
};

export class LiveClient {
	#getSocketUrl: () => Promise<string>;
	#handlers: Handlers;
	#socket: WebSocket | null = null;
	#disposed = false;
	#retry = 0;
	#lastSeq = 0;
	#nextId = 1;
	#waiting = new Map<number, Waiting>();

	constructor(getSocketUrl: () => Promise<string>, handlers: Handlers) {
		this.#getSocketUrl = getSocketUrl;
		this.#handlers = handlers;
		void this.#connect();
	}

	async #connect(): Promise<void> {
		if (this.#disposed) return;
		this.#handlers.onStatus('connecting');
		let url: string;
		try {
			url = await this.#getSocketUrl();
		} catch {
			return this.#scheduleRetry();
		}
		if (this.#disposed) return;
		const socket = new WebSocket(url);
		socket.binaryType = 'arraybuffer';
		this.#socket = socket;
		socket.onopen = () => {
			this.#retry = 0;
			this.#lastSeq = 0;
			this.#handlers.onStatus('open');
		};
		socket.onmessage = (event) => {
			if (typeof event.data === 'string') {
				const message = JSON.parse(event.data) as
					LiveState | LiveNotice | LiveFields | LiveLink | AgentViewReply | AgentViewApproved;
				if (message.type === 'state') this.#handlers.onState(message);
				else if (message.type === 'fields') this.#handlers.onFields(message.fields);
				else if (message.type === 'link') this.#handlers.onLink?.(message.url);
				else if (message.type === 'debug') this.#answer(message);
				else if (message.type === 'debug-approved') this.#handlers.onApproved?.(message);
				else this.#handlers.onNotice(message);
				return;
			}
			void this.#onBinary(new Uint8Array(event.data as ArrayBuffer));
		};
		socket.onclose = () => {
			if (this.#socket !== socket) return;
			this.#socket = null;
			this.#failAll('The connection to the relay dropped.');
			this.#handlers.onStatus('closed');
			this.#scheduleRetry();
		};
	}

	#scheduleRetry(): void {
		if (this.#disposed) return;
		const delay = Math.min(15_000, 800 * 2 ** this.#retry++);
		setTimeout(() => void this.#connect(), delay);
	}

	async #onBinary(data: Uint8Array): Promise<void> {
		let decoded: ReturnType<typeof decodeFrame>;
		try {
			decoded = decodeFrame(data);
		} catch {
			return;
		}
		const { header, jpeg } = decoded;
		if (header.seq <= this.#lastSeq && header.seq !== 1) return;
		this.#lastSeq = header.seq;
		const bitmap = await createImageBitmap(new Blob([jpeg as BlobPart], { type: 'image/jpeg' }));
		// A newer frame may have been decoded meanwhile
		if (header.seq < this.#lastSeq) return bitmap.close();
		this.#handlers.onFrame({ bitmap, header });
	}

	send(message: ViewerMessage): boolean {
		if (this.#socket?.readyState !== WebSocket.OPEN) return false;
		this.#socket.send(JSON.stringify(message));
		return true;
	}

	input(input: HumanInput): void {
		this.send({ type: 'input', input });
	}

	/** An agent-view request; rejects with `AgentViewFailure` */
	agentView<T = unknown>(request: AgentViewRequest): Promise<T> {
		const id = this.#nextId++;
		return new Promise<T>((resolve, reject) => {
			const timer = setTimeout(() => {
				this.#waiting.delete(id);
				reject(new AgentViewFailure('TIMEOUT', 'The relay did not answer.'));
			}, AGENT_VIEW_TIMEOUT_MS);
			this.#waiting.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
			if (!this.send({ type: 'debug', id, request })) {
				clearTimeout(timer);
				this.#waiting.delete(id);
				reject(new AgentViewFailure('OFFLINE', 'Not connected to the relay.'));
			}
		});
	}

	#answer(reply: AgentViewReply): void {
		const waiting = this.#waiting.get(reply.id);
		if (!waiting) return;
		this.#waiting.delete(reply.id);
		clearTimeout(waiting.timer);
		if (reply.ok) waiting.resolve(reply.result);
		else waiting.reject(new AgentViewFailure(reply.error.code, reply.error.message));
	}

	#failAll(message: string): void {
		for (const [id, waiting] of this.#waiting) {
			clearTimeout(waiting.timer);
			waiting.reject(new AgentViewFailure('OFFLINE', message));
			this.#waiting.delete(id);
		}
	}

	dispose(): void {
		this.#failAll('Closed.');
		this.#disposed = true;
		this.#socket?.close();
		this.#socket = null;
	}
}
