/**
 * The relay's end of the daemon link: at most one daemon connected at a time (a newer
 * connection replaces the older one). RPC calls are correlated by id and time out; frames and
 * state pushes fan out to listeners (the viewers).
 */
import type { WebSocket } from 'ws';
import {
	PROTOCOL_VERSION,
	RPC_TIMEOUT_MS,
	type BrowserState,
	type CodeVersion,
	type DaemonMessage,
	type ErrorCode,
	type FieldBox,
	type HumanInput,
	type MethodName,
	type Methods,
	type RelayMessage
} from 'protocol';
import { readCodeVersion } from '#lib/server/version.ts';

export class DaemonError extends Error {
	readonly code: ErrorCode;
	constructor(code: ErrorCode, message: string) {
		super(message);
		this.code = code;
	}
}

type PendingCall = {
	resolve: (value: unknown) => void;
	reject: (error: Error) => void;
	timer: NodeJS.Timeout;
};

export type DaemonStatus = {
	online: boolean;
	browser: string | null;
	/** What the connected daemon supports beyond the base protocol (`scripts`) */
	features: string[];
	/** The daemon's code version; null for daemons that do not report it (older ones) */
	code: CodeVersion | null;
	connectedAt: number | null;
	state: BrowserState | null;
};

const PING_INTERVAL_MS = 20_000;

export class DaemonLink {
	#socket: WebSocket | null = null;
	#calls = new Map<number, PendingCall>();
	#nextId = 1;
	#status: DaemonStatus = {
		online: false,
		browser: null,
		features: [],
		code: null,
		connectedAt: null,
		state: null
	};
	#ping: NodeJS.Timeout | null = null;
	#frameListeners = new Set<(frame: Buffer) => void>();
	#fieldListeners = new Set<(fields: FieldBox[]) => void>();
	#linkListeners = new Set<(url: string | null) => void>();
	#statusListeners = new Set<(status: DaemonStatus) => void>();

	get status(): DaemonStatus {
		return this.#status;
	}

	attach(socket: WebSocket): void {
		if (this.#socket) this.#socket.close(4000, 'Replaced by a newer daemon connection');
		this.#socket = socket;
		let alive = true;
		socket.on('pong', () => (alive = true));
		if (this.#ping) clearInterval(this.#ping);
		this.#ping = setInterval(() => {
			if (!alive) return socket.terminate();
			alive = false;
			socket.ping();
		}, PING_INTERVAL_MS);
		socket.ping();

		socket.on('message', (data, isBinary) => {
			if (isBinary) {
				const frame = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
				for (const listener of this.#frameListeners) listener(frame);
				return;
			}
			let message: DaemonMessage;
			try {
				message = JSON.parse(data.toString()) as DaemonMessage;
			} catch {
				return;
			}
			this.#onMessage(message);
		});
		socket.on('close', () => {
			if (this.#socket !== socket) return;
			this.#socket = null;
			if (this.#ping) clearInterval(this.#ping);
			for (const [id, call] of this.#calls) {
				clearTimeout(call.timer);
				call.reject(new DaemonError('OFFLINE', 'The machine disconnected.'));
				this.#calls.delete(id);
			}
			this.#setStatus({
				online: false,
				browser: null,
				features: [],
				code: null,
				connectedAt: null,
				state: null
			});
		});
	}

	#onMessage(message: DaemonMessage): void {
		switch (message.t) {
			case 'hello':
				if (message.version !== PROTOCOL_VERSION) {
					console.error(`[daemon] protocol ${message.version}, relay speaks ${PROTOCOL_VERSION}`);
				}
				this.#setStatus({
					online: true,
					browser: message.browser,
					features: Array.isArray(message.features) ? message.features.map(String) : [],
					code: readCodeVersion(message.code),
					connectedAt: Date.now(),
					state: message.state
				});
				return;
			case 'state':
				this.#setStatus({ ...this.#status, state: message.state });
				return;
			case 'fields':
				for (const listener of this.#fieldListeners) listener(message.fields);
				return;
			case 'link':
				for (const listener of this.#linkListeners) {
					listener(typeof message.url === 'string' ? message.url.slice(0, 2000) : null);
				}
				return;
			case 'result': {
				const call = this.#calls.get(message.id);
				if (!call) return;
				this.#calls.delete(message.id);
				clearTimeout(call.timer);
				if (message.ok) call.resolve(message.result);
				else call.reject(new DaemonError(message.error.code, message.error.message));
				return;
			}
		}
	}

	#setStatus(status: DaemonStatus): void {
		this.#status = status;
		for (const listener of this.#statusListeners) listener(status);
	}

	#send(message: RelayMessage): boolean {
		if (!this.#socket || this.#socket.readyState !== this.#socket.OPEN) return false;
		this.#socket.send(JSON.stringify(message));
		return true;
	}

	call<M extends MethodName>(
		method: M,
		params: Methods[M]['params'],
		timeoutMs = RPC_TIMEOUT_MS
	): Promise<Methods[M]['result']> {
		if (!this.#status.online) {
			return Promise.reject(
				new DaemonError('OFFLINE', 'The machine is offline. Ask the owner to check its daemon.')
			);
		}
		const id = this.#nextId++;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.#calls.delete(id);
				reject(
					new DaemonError('TIMEOUT', `The browser did not answer within ${timeoutMs / 1000} s.`)
				);
			}, timeoutMs);
			this.#calls.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
			if (!this.#send({ t: 'call', id, method, params })) {
				clearTimeout(timer);
				this.#calls.delete(id);
				reject(new DaemonError('OFFLINE', 'The machine is offline.'));
			}
		});
	}

	/** Disconnects the daemon (machine deleted, token rotated) */
	close(reason: string): void {
		this.#socket?.close(4001, reason);
	}

	input(input: HumanInput): void {
		this.#send({ t: 'input', input });
	}

	onFrame(listener: (frame: Buffer) => void): () => void {
		this.#frameListeners.add(listener);
		return () => this.#frameListeners.delete(listener);
	}

	onFields(listener: (fields: FieldBox[]) => void): () => void {
		this.#fieldListeners.add(listener);
		return () => this.#fieldListeners.delete(listener);
	}

	/** The link under the live view's pointer (never logged: it is page content) */
	onLink(listener: (url: string | null) => void): () => void {
		this.#linkListeners.add(listener);
		return () => this.#linkListeners.delete(listener);
	}

	onStatus(listener: (status: DaemonStatus) => void): () => void {
		this.#statusListeners.add(listener);
		return () => this.#statusListeners.delete(listener);
	}
}
