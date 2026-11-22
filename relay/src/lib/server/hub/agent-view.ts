/**
 * The agent view on the live page: the owner sees the page view the agent gets and acts through
 * the agent's own path. Only viewers of the relay site have it (the owner signed in there); the
 * chat panel does not. Requests go to the daemon's `debug.*` methods.
 *
 * - Reads (the current view, a search, the last view sent to the agent, boxes, inspect) are not
 *   human control. Those that scroll the real page (a later chunk, revealing an element) are.
 * - Actions are the owner's: the agent pauses as for live-view input, and Activity records them
 *   under the agent view, with refs and the host only (never the typed text or page content).
 * - A `confirm` verdict becomes an approval exactly like the agent's, decided with the viewer's
 *   existing approval message (the same checks as the approval cards). The model has no way in:
 *   no MCP tool reaches any of this.
 * - Each viewer is rate limited per kind of request. Nothing here logs page content.
 */
import { z } from 'zod';
import { record } from '#lib/server/activity.ts';
import { createApproval } from '#lib/server/approvals.ts';
import { getMachine } from '#lib/server/machines.ts';
import { checkRateLimit } from '#lib/server/rate-limit.ts';
import {
	AGENT_VIEW_CLIENT,
	AGENT_VIEW_LIMITS,
	REF_PATTERN,
	activityDetail,
	takesControl
} from '#lib/live/agent-view.ts';
import type { AgentViewActResult, AgentViewRequest } from '#lib/live/types.ts';
import { markHumanInput } from './control.ts';
import { daemonFor } from './core.ts';
import { DaemonError } from './daemon.ts';

const tabId = z
	.string()
	.regex(/^t\d{1,6}$/)
	.optional();
const ref = z.string().regex(REF_PATTERN);
const unit = z.number().min(0).max(1);

const action = z.discriminatedUnion('kind', [
	z.object({ kind: z.literal('click'), ref }),
	z.object({
		kind: z.literal('type'),
		ref,
		text: z.string().max(5000),
		submit: z.boolean().optional()
	}),
	z.object({
		kind: z.literal('select'),
		ref,
		values: z.array(z.string().max(500)).min(1).max(50)
	})
]);

export const agentViewRequest = z.discriminatedUnion('kind', [
	z.object({
		kind: z.literal('view'),
		tabId,
		page: z.number().int().min(1).max(1000).optional(),
		find: z.string().max(200).optional()
	}),
	z.object({ kind: z.literal('last'), tabId }),
	z.object({ kind: z.literal('act'), tabId, action }),
	z.object({ kind: z.literal('box'), tabId, ref, reveal: z.boolean().optional() }),
	z.object({ kind: z.literal('inspect'), tabId, x: unit, y: unit })
]);

export class AgentViewError extends Error {
	readonly code: string;
	constructor(code: string, message: string) {
		super(message);
		this.code = code;
	}
}

/** Approvals asked from the agent view, until the viewer that decides them reports the outcome */
const holder = globalThis as typeof globalThis & { __homebrowserAgentViewApprovals?: Set<string> };
const approvals = (holder.__homebrowserAgentViewApprovals ??= new Set<string>());

/** True once for an approval asked from the agent view (its outcome goes back to the panel) */
export function takeAgentViewApproval(id: string): boolean {
	return approvals.delete(id);
}

export type AgentViewContext = {
	/** A key for this viewer's rate limits */
	viewerKey: string;
	userId: string;
	machineId: string;
};

/** Whether the machine's daemon has the agent view (older ones: "update the daemon") */
export function agentViewSupported(machineId: string): boolean {
	const status = daemonFor(machineId).status;
	return !status.online || status.features.includes('debug');
}

export async function handleAgentView(
	ctx: AgentViewContext,
	request: AgentViewRequest
): Promise<unknown> {
	const daemon = daemonFor(ctx.machineId);
	if (!daemon.status.online) throw new AgentViewError('OFFLINE', 'The machine is offline.');
	if (!daemon.status.features.includes('debug')) {
		throw new AgentViewError(
			'UPDATE',
			'The daemon on this machine is too old for the agent view: update it.'
		);
	}
	const { limit, windowMs } = AGENT_VIEW_LIMITS[request.kind];
	if (!checkRateLimit(`agent-view:${request.kind}:${ctx.viewerKey}`, limit, windowMs).allowed) {
		throw new AgentViewError('BUSY', 'Too many agent-view requests: wait a moment.');
	}
	if (takesControl(request)) markHumanInput(ctx.machineId);
	try {
		switch (request.kind) {
			case 'view':
				return await daemon.call('debug.view', {
					tabId: request.tabId,
					...(request.find?.trim() ? { find: request.find.trim() } : {}),
					...(request.page !== undefined ? { page: request.page } : {})
				});
			case 'last':
				return await daemon.call('debug.last', { tabId: request.tabId });
			case 'box':
				return await daemon.call('debug.box', {
					tabId: request.tabId,
					ref: request.ref,
					reveal: request.reveal === true
				});
			case 'inspect':
				return await daemon.call('debug.inspect', {
					tabId: request.tabId,
					x: request.x,
					y: request.y
				});
			case 'act':
				return await act(ctx, request);
		}
	} catch (cause) {
		if (cause instanceof DaemonError) throw new AgentViewError(cause.code, cause.message);
		throw cause;
	}
}

async function act(
	ctx: AgentViewContext,
	request: Extract<AgentViewRequest, { kind: 'act' }>
): Promise<AgentViewActResult> {
	const daemon = daemonFor(ctx.machineId);
	const machine = await getMachine(ctx.userId, ctx.machineId);
	const tab = daemon.status.state?.tabs.find((item) =>
		request.tabId ? item.id === request.tabId : item.active
	);
	const log = (outcome: 'ok' | 'error' | 'pending' | 'blocked', url: string | undefined) =>
		record({
			kind: 'viewer',
			action: 'agent view',
			detail: activityDetail(request.action, url),
			outcome,
			clientName: AGENT_VIEW_CLIENT,
			userId: ctx.userId,
			machineName: machine?.name ?? null
		});
	let result;
	try {
		result = await daemon.call('debug.act', { tabId: request.tabId, action: request.action });
	} catch (cause) {
		await log('error', tab?.url);
		throw cause;
	}
	switch (result.status) {
		case 'done':
			await log('ok', result.page?.url ?? tab?.url);
			return result;
		case 'blocked':
			await log('blocked', tab?.url);
			return result;
		case 'needs_approval': {
			const { screenshot: _screenshot, ...review } = result.review;
			const approval = await createApproval({
				machineId: ctx.machineId,
				machineName: machine?.name ?? 'Machine',
				userId: ctx.userId,
				pendingId: result.pendingId,
				review: result.review,
				intent: null,
				clientName: AGENT_VIEW_CLIENT
			});
			approvals.add(approval.id);
			// Decided elsewhere (the approvals page) or expired: forgotten after a while
			if (approvals.size > 200) approvals.delete(approvals.values().next().value!);
			// The approval itself is logged by createApproval
			return { status: 'needs_approval', approvalId: approval.id, review };
		}
	}
}
