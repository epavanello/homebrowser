/**
 * Live viewers: the relay site's live page and the chat panel (MCP App). Each one is a
 * WebSocket opened with a single-use grant. The relay forwards screencast frames to them
 * (dropping frames for a viewer that cannot keep up), pushes state (tabs, pending approvals,
 * open handoff) and relays their input, approvals and handoff answers.
 *
 * Every viewer watches one machine (its grant says which). The screencast of a machine runs only
 * while at least one viewer watches it. Viewers of the relay site also have the agent view
 * (`agent-view.ts`), answered by request id.
 */
import { APPROVALS_IN_CHAT } from '$app/env/private';
import { randomUUID } from 'node:crypto';
import type { WebSocket } from 'ws';
import { z } from 'zod';
import { record } from '#lib/server/activity.ts';
import { decideApproval, pendingApprovals, takeResult } from '#lib/server/approvals.ts';
import { closeHandoff, currentHandoff } from '#lib/server/handoffs.ts';
import { getMachine } from '#lib/server/machines.ts';
import type {
	AgentViewApproved,
	AgentViewReply,
	LiveFields,
	LiveLink,
	LiveNotice,
	LiveState
} from '#lib/live/types.ts';
import {
	AgentViewError,
	agentViewRequest,
	agentViewSupported,
	handleAgentView,
	takeAgentViewApproval
} from './agent-view.ts';
import { markHumanInput } from './control.ts';
import { bus, daemonFor, onLink } from './core.ts';
import type { DaemonLink } from './daemon.ts';
import type { Grant, GrantVia } from './grants.ts';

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
	z.object({ type: z.literal('nav'), action: z.enum(['back', 'forward', 'reload', 'stop']) }),
	z.object({ type: z.literal('go'), url: z.url({ protocol: /^https?$/ }).max(2000) }),
	z.object({
		type: z.literal('viewport'),
		width: z.number().int().min(100).max(4000).optional(),
		height: z.number().int().min(100).max(4000).optional()
	}),
	z.object({ type: z.literal('zoom'), level: z.number().min(0.5).max(2) }),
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
	}),
	z.object({
		type: z.literal('debug'),
		id: z
			.number()
			.int()
			.min(1)
			.max(2 ** 31),
		request: agentViewRequest
	})
]);

/** What a viewer is told (JSON); frames travel as binary messages */
export type ViewerState = LiveState;
export type ViewerNotice = LiveNotice;

type Viewer = {
	/** For per-viewer rate limits */
	key: string;
	socket: WebSocket;
	via: GrantVia;
	userId: string;
	machineId: string;
};

/** Viewers and screencast state of one machine */
type Group = {
	viewers: Set<Viewer>;
	lastFrame: Buffer | null;
	/** Editable fields on the current frame (JSON message, re-sent to viewers who join) */
	lastFields: string | null;
	streaming: boolean;
};

class Viewers {
	#groups = new Map<string, Group>();

	constructor() {
		onLink((machineId, link) => this.#watch(machineId, link));
		bus.on('changed', (machineId: string) => void this.broadcast(machineId));
	}

	#group(machineId: string): Group {
		let group = this.#groups.get(machineId);
		if (!group) {
			group = { viewers: new Set(), lastFrame: null, lastFields: null, streaming: false };
			this.#groups.set(machineId, group);
		}
		return group;
	}

	#watch(machineId: string, link: DaemonLink): void {
		link.onFrame((frame) => {
			const group = this.#group(machineId);
			group.lastFrame = frame;
			for (const viewer of group.viewers) {
				if (viewer.socket.bufferedAmount < MAX_VIEWER_BUFFER)
					viewer.socket.send(frame, { binary: true });
			}
		});
		link.onFields((fields) => {
			const group = this.#group(machineId);
			const message: LiveFields = { type: 'fields', fields };
			group.lastFields = JSON.stringify(message);
			for (const viewer of group.viewers) {
				if (viewer.socket.readyState === viewer.socket.OPEN) viewer.socket.send(group.lastFields);
			}
		});
		link.onLink((url) => {
			const group = this.#group(machineId);
			const message = JSON.stringify({ type: 'link', url } satisfies LiveLink);
			for (const viewer of group.viewers) {
				if (viewer.socket.readyState === viewer.socket.OPEN) viewer.socket.send(message);
			}
		});
		link.onStatus((status) => {
			const group = this.#group(machineId);
			// A daemon that (re)connects while people watch starts streaming again
			if (status.online && group.viewers.size > 0 && !group.streaming)
				void this.#startStream(machineId);
			if (!status.online) group.streaming = false;
			void this.broadcast(machineId);
		});
	}

	count(machineId: string): number {
		return this.#groups.get(machineId)?.viewers.size ?? 0;
	}

	add(socket: WebSocket, grant: Grant): void {
		const viewer: Viewer = {
			key: randomUUID(),
			socket,
			via: grant.via,
			userId: grant.userId,
			machineId: grant.machineId
		};
		daemonFor(viewer.machineId);
		const group = this.#group(viewer.machineId);
		group.viewers.add(viewer);
		void getMachine(viewer.userId, viewer.machineId).then((machine) =>
			record({
				kind: 'viewer',
				action: 'opened',
				detail: viewer.via === 'chat' ? 'Live view in chat' : 'Live view on the site',
				userId: viewer.userId,
				machineName: machine?.name ?? null
			})
		);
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
			group.viewers.delete(viewer);
			if (group.viewers.size === 0 && group.streaming) {
				group.streaming = false;
				void daemonFor(viewer.machineId)
					.call('view.stop', {})
					.catch(() => {});
			}
		});
		void this.#sendState(viewer);
		if (group.lastFrame) socket.send(group.lastFrame, { binary: true });
		if (group.lastFields) socket.send(group.lastFields);
		if (!group.streaming) void this.#startStream(viewer.machineId);
	}

	async #startStream(machineId: string): Promise<void> {
		const link = daemonFor(machineId);
		if (!link.status.online) return;
		const group = this.#group(machineId);
		group.streaming = true;
		try {
			await link.call('view.start', { ...FRAME_SIZE, quality: 70 });
		} catch {
			group.streaming = false;
		}
	}

	async #onMessage(viewer: Viewer, message: z.infer<typeof viewerMessage>): Promise<void> {
		switch (message.type) {
			case 'input':
				// Watching with the pointer over the view is not taking the wheel: only presses,
				// keys, scrolling and navigation pause the agent
				if (!(message.input.type === 'mouse' && message.input.event === 'move')) {
					markHumanInput(viewer.machineId);
				}
				daemonFor(viewer.machineId).input(message.input);
				return;
			case 'approval': {
				if (viewer.via === 'chat' && !APPROVALS_IN_CHAT) {
					return this.#notice(
						viewer,
						'error',
						'Approvals happen on the relay site (APPROVALS_IN_CHAT is off).'
					);
				}
				const pending = await pendingApprovals(viewer.machineId);
				if (!pending.some((item) => item.id === message.id)) {
					return this.#notice(viewer, 'error', 'This approval is not pending on this machine.');
				}
				const result = await decideApproval({
					userId: viewer.userId,
					id: message.id,
					approve: message.decision === 'approve',
					via: viewer.via
				});
				// Asked from the agent view: the panel shows the outcome as the agent would get it
				if (takeAgentViewApproval(message.id)) {
					const approved: AgentViewApproved = {
						type: 'debug-approved',
						approvalId: message.id,
						status: result.status,
						result: takeResult(message.id),
						error: result.status === 'failed' ? (result.outcome ?? 'The action failed.') : null
					};
					this.#send(viewer, approved);
				}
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
					machineId: viewer.machineId,
					id: message.id,
					status: message.action === 'done' ? 'done' : 'cancelled',
					note: message.note?.trim() || null,
					userId: viewer.userId
				});
				return this.#notice(viewer, 'info', 'Control handed back to the agent.');
			case 'debug':
				return this.#agentView(viewer, message.id, message.request);
		}
	}

	/** The relay site's agent view only: never the chat panel */
	async #agentView(
		viewer: Viewer,
		id: number,
		request: z.infer<typeof agentViewRequest>
	): Promise<void> {
		let reply: AgentViewReply;
		try {
			if (viewer.via !== 'web') {
				throw new AgentViewError('BAD_INPUT', 'The agent view is on the relay site only.');
			}
			const result = await handleAgentView(
				{ viewerKey: viewer.key, userId: viewer.userId, machineId: viewer.machineId },
				request
			);
			reply = { type: 'debug', id, ok: true, result };
		} catch (cause) {
			const known = cause instanceof AgentViewError;
			if (!known) console.error('[agent-view] failed', cause instanceof Error ? cause.name : cause);
			reply = {
				type: 'debug',
				id,
				ok: false,
				error: known
					? { code: cause.code, message: cause.message }
					: { code: 'BROWSER', message: 'Something went wrong.' }
			};
		}
		this.#send(viewer, reply);
	}

	#send(viewer: Viewer, message: AgentViewReply | AgentViewApproved): void {
		if (viewer.socket.readyState === viewer.socket.OPEN)
			viewer.socket.send(JSON.stringify(message));
	}

	#notice(viewer: Viewer, level: ViewerNotice['level'], message: string): void {
		const notice: ViewerNotice = { type: 'notice', level, message };
		if (viewer.socket.readyState === viewer.socket.OPEN) viewer.socket.send(JSON.stringify(notice));
	}

	async #stateFor(machineId: string, via: GrantVia, userId: string): Promise<ViewerState> {
		const [approvals, handoff, machine] = await Promise.all([
			pendingApprovals(machineId),
			currentHandoff(machineId),
			getMachine(userId, machineId)
		]);
		const status = daemonFor(machineId).status;
		return {
			type: 'state',
			via,
			machine: { id: machineId, name: machine?.name ?? 'Machine', slug: machine?.slug ?? '' },
			daemon: { online: status.online, browser: status.browser },
			browser: status.state,
			approvals,
			handoff,
			canApprove: via === 'web' || APPROVALS_IN_CHAT,
			agentView: via !== 'web' ? 'off' : agentViewSupported(machineId) ? 'ready' : 'update'
		};
	}

	async #sendState(viewer: Viewer): Promise<void> {
		const state = await this.#stateFor(viewer.machineId, viewer.via, viewer.userId);
		if (viewer.socket.readyState === viewer.socket.OPEN) viewer.socket.send(JSON.stringify(state));
	}

	async broadcast(machineId: string): Promise<void> {
		const group = this.#groups.get(machineId);
		if (!group || group.viewers.size === 0) return;
		const states = new Map<GrantVia, string>();
		for (const viewer of group.viewers) {
			if (!states.has(viewer.via)) {
				states.set(
					viewer.via,
					JSON.stringify(await this.#stateFor(machineId, viewer.via, viewer.userId))
				);
			}
			if (viewer.socket.readyState === viewer.socket.OPEN)
				viewer.socket.send(states.get(viewer.via)!);
		}
	}
}

const holder = globalThis as typeof globalThis & { __homebrowserViewers?: Viewers };
export const viewers: Viewers = (holder.__homebrowserViewers ??= new Viewers());
