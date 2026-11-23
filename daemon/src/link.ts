/**
 * The daemon's only network link: an outgoing WebSocket to the relay. Reconnects forever with
 * backoff; the relay pings every 20 s, so a silent link is torn down and redialled.
 */
import WebSocket from 'ws';
import {
	DAEMON_FEATURES,
	PROTOCOL_VERSION,
	type BrowserState,
	type CodeVersion,
	type DaemonMessage,
	type MethodName,
	type RelayMessage
} from 'protocol';
import type { Agent } from './agent.ts';
import { withTimeout, type HomeBrowser } from './browser.ts';
import { RpcFailure, toRpcError } from './errors.ts';
import { LiveView } from './screencast.ts';
import type { Scripts } from './scripts.ts';

const PING_TIMEOUT_MS = 60_000;

export class RelayLink {
	#browser: HomeBrowser;
	#agent: Agent;
	#socket: WebSocket | null = null;
	#live: LiveView;
	#attempt = 0;
	#watchdog: NodeJS.Timeout | null = null;

	#scripts: Scripts;
	#code: CodeVersion;

	constructor(browser: HomeBrowser, agent: Agent, scripts: Scripts, code: CodeVersion) {
		this.#browser = browser;
		this.#agent = agent;
		this.#scripts = scripts;
		this.#code = code;
		this.#live = new LiveView(
			browser,
			(frame) => {
				if (this.#socket?.readyState === WebSocket.OPEN) this.#socket.send(frame, { binary: true });
			},
			() => this.#socket?.bufferedAmount ?? 0
		);
		this.#live.onFields((tabId, fields) => this.#send({ t: 'fields', tabId, fields }));
		this.#live.onLink((tabId, url) => this.#send({ t: 'link', tabId, url }));
		browser.onState((state) => this.#send({ t: 'state', state }));
	}

	start(): void {
		this.#connect();
	}

	#connect(): void {
		const { relayUrl, token } = this.#browser.config;
		const socket = new WebSocket(relayUrl, {
			headers: { Authorization: `Bearer ${token}` },
			handshakeTimeout: 15_000,
			maxPayload: 4 * 1024 * 1024
		});
		this.#socket = socket;

		socket.on('open', async () => {
			this.#attempt = 0;
			console.log(`[link] connected to ${relayUrl}`);
			this.#armWatchdog();
			const empty: BrowserState = {
				tabs: [],
				activeTabId: null,
				viewport: this.#browser.config.screen
			};
			const state = await withTimeout(this.#browser.state(), 5000, empty);
			this.#send({
				t: 'hello',
				version: PROTOCOL_VERSION,
				browser: this.#browser.version,
				state,
				features: [...DAEMON_FEATURES],
				code: this.#code
			});
		});
		socket.on('ping', () => this.#armWatchdog());
		socket.on('message', (data, isBinary) => {
			if (isBinary) return;
			let message: RelayMessage;
			try {
				message = JSON.parse(data.toString()) as RelayMessage;
			} catch {
				return;
			}
			void this.#handle(message);
		});
		socket.on('unexpected-response', (_request, response) => {
			console.error(`[link] relay refused the connection: HTTP ${response.statusCode}`);
		});
		socket.on('error', (cause) => console.error(`[link] ${cause.message}`));
		socket.on('close', () => {
			if (this.#socket !== socket) return;
			this.#socket = null;
			if (this.#watchdog) clearTimeout(this.#watchdog);
			// Nobody can watch without a relay: stop encoding frames
			void this.#live.stop();
			const delay = Math.min(30_000, 1000 * 2 ** this.#attempt++) + Math.random() * 500;
			console.log(`[link] disconnected, retrying in ${Math.round(delay / 1000)} s`);
			setTimeout(() => this.#connect(), delay);
		});
	}

	#armWatchdog(): void {
		if (this.#watchdog) clearTimeout(this.#watchdog);
		this.#watchdog = setTimeout(() => {
			console.error('[link] no ping from the relay, reconnecting');
			this.#socket?.terminate();
		}, PING_TIMEOUT_MS);
	}

	#send(message: DaemonMessage): void {
		if (this.#socket?.readyState === WebSocket.OPEN) this.#socket.send(JSON.stringify(message));
	}

	async #handle(message: RelayMessage): Promise<void> {
		if (message.t === 'ping') return this.#send({ t: 'pong' });
		if (message.t === 'input') {
			await this.#live.input(message.input).catch((cause) => {
				console.error(
					'[live] input failed',
					cause instanceof Error ? cause.message.split('\n')[0] : cause
				);
			});
			return;
		}
		try {
			const result = await this.#call(message.method, message.params as Record<string, unknown>);
			this.#send({ t: 'result', id: message.id, ok: true, result });
		} catch (cause) {
			const error = toRpcError(cause);
			if (error.code === 'BROWSER') console.error(`[rpc] ${message.method}: ${error.message}`);
			this.#send({ t: 'result', id: message.id, ok: false, error });
		}
	}

	async #call(method: MethodName, params: Record<string, unknown>): Promise<unknown> {
		const tabId = typeof params.tabId === 'string' ? params.tabId : undefined;
		switch (method) {
			case 'state':
				return this.#browser.state();
			case 'snapshot':
				return this.#agent.snapshot(tabId);
			case 'read':
				return this.#agent.read({
					tabId,
					page: typeof params.page === 'number' ? params.page : undefined,
					find: typeof params.find === 'string' ? params.find : undefined
				});
			case 'screenshot':
				return this.#agent.screenshot(tabId, params.fullPage === true, params.marks === true);
			case 'act':
				return this.#agent.act(params.action as never, tabId);
			case 'confirm':
				return this.#agent.confirm(String(params.pendingId));
			case 'discard':
				return { discarded: this.#agent.discard(String(params.pendingId)) };
			case 'view.start':
				await this.#live.start({
					maxWidth: Number(params.maxWidth) || 1280,
					maxHeight: Number(params.maxHeight) || 800,
					quality: Number(params.quality) || this.#browser.config.frameQuality
				});
				return { ok: true };
			case 'view.stop':
				await this.#live.stop();
				return { ok: true };
			case 'script.op':
				return this.#scripts.op(params.runId, params.hosts, params.op as never);
			case 'script.end':
				return this.#scripts.end(params.runId);
			case 'debug.view':
				return this.#agent.debugView(params);
			case 'debug.last':
				return this.#agent.debugLast(tabId);
			case 'debug.act':
				return this.#agent.debugAct(params.action, tabId);
			case 'debug.box':
				return { box: await this.#agent.debugBox(tabId, params.ref, params.reveal === true) };
			case 'debug.inspect':
				return this.#agent.debugInspect(tabId, params.x, params.y);
			case 'inspect':
				return this.#agent.inspect(tabId, params.ref);
			default:
				throw new RpcFailure('BAD_INPUT', `Unknown method ${String(method)}`);
		}
	}
}
