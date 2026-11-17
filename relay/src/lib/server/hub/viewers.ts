/**
 * Live viewers: the relay site's live page and the chat panel (MCP App). Each one is a
 * WebSocket opened with a single-use grant. The relay forwards screencast frames to them
 * (dropping frames for a viewer that cannot keep up), pushes state (tabs, pending approvals,
 * open handoff) and relays their input, approvals and handoff answers.
 *
 * The screencast runs only while at least one viewer is connected.
 */
import { APPROVALS_IN_CHAT } from '$app/env/private';
import type { WebSocket } from 'ws';
import { z } from 'zod';
import { record } from '#lib/server/activity.ts';
import { decideApproval, pendingApprovals, type ApprovalView } from '#lib/server/approvals.ts';
import { closeHandoff, currentHandoff, type HandoffView } from '#lib/server/handoffs.ts';
import { markHumanInput } from './control.ts';
import { bus, daemon } from './core.ts';
import type { LiveNotice, LiveState } from '#lib/live/types.ts';
import type { GrantVia } from './grants.ts';

/** Per viewer: frames beyond this backlog are dropped, the next one catches up */
const MAX_VIEWER_BUFFER = 1024 * 1024;
const FRAME_SIZE = { maxWidth: 1600, maxHeight: 1000 };

const unit = z.number().min(0).max(1);
const modifiers = z.number().int().min(0).max(15);
const humanInput = z.discriminatedUnion('type', [
	z.object({
		type: z.literal('mouse'),
		event: z.enum(['down', 'up', 'move']),
		x: unit,
		y: unit,
		button: z.enum(['none', 'left', 'middle', 'right']),
		clickCount: z.number().int().min(0).max(3),
		modifiers
	}),
	z.object({
		type: z.literal('wheel'),
		x: unit,
		y: unit,
		deltaX: z.number().min(-5000).max(5000),
		deltaY: z.number().min(-5000).max(5000),
		modifiers
	}),
	z.object({
		type: z.literal('key'),
		event: z.enum(['down', 'up']),
		key: z.string().max(32),
		code: z.string().max(32),
		keyCode: z.number().int().min(0).max(255),
		modifiers
	}),
	z.object({ type: z.literal('text'), text: z.string().min(1).max(5000) }),
	z.object({ type: z.literal('nav'), action: z.enum(['back', 'forward', 'reload']) }),
	z.object({ type: z.literal('go'), url: z.url({ protocol: /^https?$/ }).max(2000) }),
	z.object({
		type: z.literal('tab'),
		action: z.enum(['select', 'new', 'close']),
		tabId: z.string().max(16).optional()
	})
]);

const viewerMessage = z.discriminatedUnion('type', [
	z.object({ type: z.literal('input'), input: humanInput }),
	z.object({
		type: z.literal('approval'),
		id: z.string().max(64),
		decision: z.enum(['approve', 'reject'])
	}),
	z.object({
		type: z.literal('handoff'),
		id: z.string().max(64),
		action: z.enum(['done', 'cancel']),
		note: z.string().max(1000).optional()
	})
]);

/** What a viewer is told (JSON); frames travel as binary messages */
export type ViewerState = LiveState;
export type ViewerNotice = LiveNotice;

type Viewer = { socket: WebSocket; via: GrantVia };

class Viewers {
	#viewers = new Set<Viewer>();
	#lastFrame: Buffer | null = null;
	#streaming = false;

	constructor() {
		daemon.onFrame((frame) => {
			this.#lastFrame = frame;
			for (const viewer of this.#viewers) {
				if (viewer.socket.bufferedAmount < MAX_VIEWER_BUFFER)
					viewer.socket.send(frame, { binary: true });
			}
		});
		daemon.onStatus((status) => {
			// A daemon that (re)connects while people watch starts streaming again
			if (status.online && this.#viewers.size > 0 && !this.#streaming) void this.#startStream();
			if (!status.online) this.#streaming = false;
			void this.broadcast();
		});
		bus.on('changed', () => void this.broadcast());
	}

	get count(): number {
		return this.#viewers.size;
	}

	add(socket: WebSocket, via: GrantVia): void {
		const viewer: Viewer = { socket, via };
		this.#viewers.add(viewer);
		void record({
			kind: 'viewer',
			action: 'opened',
			detail: via === 'chat' ? 'Live view in chat' : 'Live view on the site'
		});
		socket.on('message', (data, isBinary) => {
			if (isBinary) return;
			let parsed: z.infer<typeof viewerMessage>;
			try {
				parsed = viewerMessage.parse(JSON.parse(data.toString()));
			} catch {
				return this.#notice(viewer, 'error', 'Message not understood.');
			}
			void this.#onMessage(viewer, parsed).catch((cause) => {
				this.#notice(
					viewer,
					'error',
					cause instanceof Error ? cause.message : 'Something went wrong.'
				);
			});
		});
		socket.on('close', () => {
			this.#viewers.delete(viewer);
			if (this.#viewers.size === 0 && this.#streaming) {
				this.#streaming = false;
				void daemon.call('view.stop', {}).catch(() => {});
			}
		});
		void this.#sendState(viewer);
		if (this.#lastFrame) socket.send(this.#lastFrame, { binary: true });
		if (!this.#streaming) void this.#startStream();
	}

	async #startStream(): Promise<void> {
		if (!daemon.status.online) return;
		this.#streaming = true;
		try {
			await daemon.call('view.start', { ...FRAME_SIZE, quality: 70 });
		} catch {
			this.#streaming = false;
		}
	}

	async #onMessage(viewer: Viewer, message: z.infer<typeof viewerMessage>): Promise<void> {
		switch (message.type) {
			case 'input':
				markHumanInput();
				daemon.input(message.input);
				return;
			case 'approval': {
				if (viewer.via === 'chat' && !APPROVALS_IN_CHAT) {
					return this.#notice(
						viewer,
						'error',
						'Approvals happen on the relay site (APPROVALS_IN_CHAT is off).'
					);
				}
				const result = await decideApproval({
					id: message.id,
					approve: message.decision === 'approve',
					via: viewer.via
				});
				return this.#notice(
					viewer,
					result.status === 'failed' ? 'error' : 'info',
					result.status === 'failed'
						? (result.outcome ?? 'The action failed.')
						: message.decision === 'approve'
							? 'Approved: the action ran.'
							: 'Rejected.'
				);
			}
			case 'handoff':
				await closeHandoff({
					id: message.id,
					status: message.action === 'done' ? 'done' : 'cancelled',
					note: message.note?.trim() || null
				});
				return this.#notice(viewer, 'info', 'Control handed back to the agent.');
		}
	}

	#notice(viewer: Viewer, level: ViewerNotice['level'], message: string): void {
		const notice: ViewerNotice = { type: 'notice', level, message };
		if (viewer.socket.readyState === viewer.socket.OPEN) viewer.socket.send(JSON.stringify(notice));
	}

	async #stateFor(via: GrantVia): Promise<ViewerState> {
		const [approvals, handoff] = await Promise.all([pendingApprovals(), currentHandoff()]);
		const status = daemon.status;
		return {
			type: 'state',
			via,
			daemon: { online: status.online, browser: status.browser },
			browser: status.state,
			approvals,
			handoff,
			canApprove: via === 'web' || APPROVALS_IN_CHAT
		};
	}

	async #sendState(viewer: Viewer): Promise<void> {
		const state = await this.#stateFor(viewer.via);
		if (viewer.socket.readyState === viewer.socket.OPEN) viewer.socket.send(JSON.stringify(state));
	}

	async broadcast(): Promise<void> {
		if (this.#viewers.size === 0) return;
		const states = new Map<GrantVia, string>();
		for (const viewer of this.#viewers) {
			if (!states.has(viewer.via))
				states.set(viewer.via, JSON.stringify(await this.#stateFor(viewer.via)));
			if (viewer.socket.readyState === viewer.socket.OPEN)
				viewer.socket.send(states.get(viewer.via)!);
		}
	}
}

const holder = globalThis as typeof globalThis & { __homebrowserViewers?: Viewers };
export const viewers: Viewers = (holder.__homebrowserViewers ??= new Viewers());
