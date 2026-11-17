/**
 * Browser side of the live view: one WebSocket per viewer, opened with a single-use grant URL
 * (`getSocketUrl` asks for a fresh one on every (re)connection). Frames are decoded off the
 * main thread (`createImageBitmap`) and stale ones dropped.
 */
import { decodeFrame, type FrameHeader, type HumanInput } from 'protocol';
import type { LiveFields, LiveNotice, LiveState, ViewerMessage } from './types.ts';

export type LiveFrame = { bitmap: ImageBitmap; header: FrameHeader };
export type ConnectionStatus = 'connecting' | 'open' | 'closed';

type Handlers = {
	onFrame: (frame: LiveFrame) => void;
	onState: (state: LiveState) => void;
	onNotice: (notice: LiveNotice) => void;
	onFields: (fields: LiveFields['fields']) => void;
	onStatus: (status: ConnectionStatus) => void;
};

export class LiveClient {
	#getSocketUrl: () => Promise<string>;
	#handlers: Handlers;
	#socket: WebSocket | null = null;
	#disposed = false;
	#retry = 0;
	#lastSeq = 0;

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
				const message = JSON.parse(event.data) as LiveState | LiveNotice | LiveFields;
				if (message.type === 'state') this.#handlers.onState(message);
				else if (message.type === 'fields') this.#handlers.onFields(message.fields);
				else this.#handlers.onNotice(message);
				return;
			}
			void this.#onBinary(new Uint8Array(event.data as ArrayBuffer));
		};
		socket.onclose = () => {
			if (this.#socket !== socket) return;
			this.#socket = null;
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

	dispose(): void {
		this.#disposed = true;
		this.#socket?.close();
		this.#socket = null;
	}
}
