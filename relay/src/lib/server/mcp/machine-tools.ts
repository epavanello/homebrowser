/**
 * `machine_list` and `machine_switch`: Toolkien's `workspace_list` / `workspace_switch` for
 * home browsers. The switch needs the human's confirmation: a dialog in the client (form
 * elicitation), the relay's confirmation page (URL elicitation), or a link to give the human.
 */
import { ORIGIN } from '$app/env/private';
import { inputRequired, type CallToolResult, type McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { daemonFor } from '#lib/server/hub/index.ts';
import { getActiveMachine, label, listMachines, type Machine } from '#lib/server/machines.ts';
import {
	readSwitchConfirmation,
	SWITCH_INPUT_KEY,
	switchElicitation,
	switchMessage
} from './elicitation.ts';
import { applySwitch, createSwitchRequest, getSwitchRequest } from './switch.ts';
import type { ToolEnv } from './env.ts';

const text = (value: string): CallToolResult => ({ content: [{ type: 'text', text: value }] });
const failure = (value: string): CallToolResult => ({
	isError: true,
	content: [{ type: 'text', text: value }]
});

function listText(machines: Machine[], active: Machine | null): string {
	if (machines.length === 0) {
		return `No machines yet. The owner adds one at ${ORIGIN}/machines and starts its daemon.`;
	}
	const lines = machines.map((machine) => {
		const status = daemonFor(machine.id).status;
		const flags = [status.online ? `online, ${status.browser ?? 'browser'}` : 'offline'];
		return `- ${label(machine)}: ${flags.join(', ')}${machine.id === active?.id ? ' [active]' : ''}`;
	});
	return [
		`Active machine: ${active ? label(active) : '(none)'}`,
		``,
		`Machines (home browsers):`,
		...lines,
		``,
		`Switch only when the user asks, with machine_switch and the machine slug.`
	].join('\n');
}

const switchInput = z.object({
	machine: z
		.string()
		.trim()
		.min(1)
		.max(100)
		.describe('Slug (as listed by machine_list) or id of the machine to switch to')
});

export function registerMachineTools(server: McpServer, env: (ctx: unknown) => ToolEnv): void {
	server.registerTool(
		'machine_list',
		{
			title: 'List machines',
			description:
				"List the user's home browsers (machines: a Raspberry Pi at home, a Mac at the office, …) with their status, and show which one this client uses. Every browser_* tool works on the active machine.",
			inputSchema: z.object({}),
			annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false }
		},
		async (_input, ctx) => {
			const { request } = env(ctx);
			const [machines, active] = await Promise.all([
				listMachines(request.userId),
				getActiveMachine(request.userId, request.clientId)
			]);
			return text(listText(machines, active));
		}
	);

	server.registerTool(
		'machine_switch',
		{
			title: 'Switch machine',
			description:
				'Change the home browser this client uses. Call it ONLY when the user explicitly asks to use another machine. The user must confirm the switch (a dialog in the client, or a link to open); until then nothing changes. Every switch is logged.',
			inputSchema: switchInput,
			annotations: {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false
			}
		},
		async ({ machine: wanted }, ctx) => {
			const tool = env(ctx);
			const { userId, clientId, clientName } = tool.request;
			const subject = { userId, clientId, clientName };
			const [machines, active] = await Promise.all([
				listMachines(userId),
				getActiveMachine(userId, clientId)
			]);
			const target = machines.find((item) => item.slug === wanted || item.id === wanted);
			if (!target) return failure(`No machine "${wanted}" for this user. Call machine_list first.`);
			const notSwitched = (reason: string) =>
				text(`${reason} The active machine is still ${active ? label(active) : '(none)'}.`);
			const switched = () =>
				text(
					`Switched to ${label(target)}. browser_* tools from this client now drive this machine.`
				);

			// Second round (2026-07-28): the human answered the dialog sent in the first round
			const state = tool.requestState;
			if (state?.kind === 'switch_form' && state.toMachineId === target.id) {
				const confirmed = readSwitchConfirmation(tool.inputResponses);
				if (confirmed === true) {
					await applySwitch(subject, target.id, 'elicitation_form');
					return switched();
				}
				if (confirmed === false) return notSwitched('The user did not confirm the switch.');
			}
			if (state?.kind === 'switch_url') {
				const request = getSwitchRequest(state.requestId, userId);
				if (request?.status === 'confirmed' && request.toMachineId === target.id) return switched();
				if (request?.status === 'rejected') return notSwitched('The user rejected the switch.');
			}

			if (target.id === active?.id) return text(`${label(target)} is already the active machine.`);

			const message = switchMessage({ clientName, from: active, to: target });
			if (tool.era === 'modern' && tool.elicitation.form) {
				return inputRequired({
					inputRequests: { [SWITCH_INPUT_KEY]: switchElicitation(message, target.name) },
					requestState: await tool.mintState({ kind: 'switch_form', toMachineId: target.id })
				}) as unknown as CallToolResult;
			}
			const request = createSwitchRequest({
				userId,
				clientId,
				clientName,
				fromMachineId: active?.id ?? null,
				toMachineId: target.id
			});
			const url = `${ORIGIN}/consent?switch=${request.id}`;
			if (tool.era === 'modern' && tool.elicitation.url) {
				return inputRequired({
					inputRequests: { [SWITCH_INPUT_KEY]: inputRequired.elicitUrl({ message, url }) },
					requestState: await tool.mintState({ kind: 'switch_url', requestId: request.id })
				}) as unknown as CallToolResult;
			}
			return text(
				[
					`Status: pending_confirmation`,
					`The user must confirm switching from ${active ? label(active) : '(none)'} to ${label(target)}.`,
					`Ask the user to open this link (valid for 10 minutes):`,
					url,
					``,
					`Then call machine_list to check the active machine. You cannot confirm it yourself.`
				].join('\n')
			);
		}
	);
}
