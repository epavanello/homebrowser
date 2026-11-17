/**
 * `machine_list` and `machine_switch`: which home browser this client drives. Like Toolkien's
 * workspace tools, without the extra confirmation round: approving the `machine_switch` call in
 * the client is the confirmation.
 */
import { ORIGIN } from '$app/env/private';
import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { daemonFor } from '#lib/server/hub/index.ts';
import { getActiveMachine, label, listMachines, type Machine } from '#lib/server/machines.ts';
import type { McpRequestContext } from './endpoint.ts';
import { applySwitch } from './switch.ts';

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
		const state = status.online ? `online, ${status.browser ?? 'browser'}` : 'offline';
		return `- ${label(machine)}: ${state}${machine.id === active?.id ? ' [active]' : ''}`;
	});
	return [
		`Active machine: ${active ? label(active) : '(none)'}`,
		``,
		`Machines (home browsers):`,
		...lines
	].join('\n');
}

export function registerMachineTools(server: McpServer, ctx: McpRequestContext): void {
	server.registerTool(
		'machine_list',
		{
			title: 'List machines',
			description:
				"List the user's home browsers (machines: a Raspberry Pi at home, a Mac at the office, …) with their status, and show which one this client drives. Every browser_* tool works on the active machine.",
			inputSchema: z.object({}),
			annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false }
		},
		async () => {
			const [machines, active] = await Promise.all([
				listMachines(ctx.userId),
				getActiveMachine(ctx.userId, ctx.clientId)
			]);
			return text(listText(machines, active));
		}
	);

	server.registerTool(
		'machine_switch',
		{
			title: 'Switch machine',
			description:
				'Make another of the user\'s machines the one this client drives. Use it only when the user asks to work on another machine ("use the office Mac"). Takes effect at once; logged.',
			inputSchema: z.object({
				machine: z
					.string()
					.trim()
					.min(1)
					.max(100)
					.describe('Slug (as listed by machine_list) or id of the machine')
			}),
			annotations: {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false
			}
		},
		async ({ machine: wanted }) => {
			const machines = await listMachines(ctx.userId);
			const target = machines.find((item) => item.slug === wanted || item.id === wanted);
			if (!target) return failure(`No machine "${wanted}". Call machine_list first.`);
			await applySwitch(ctx, target.id, 'mcp');
			const online = daemonFor(target.id).status.online;
			return text(
				`Switched to ${label(target)}${online ? '' : ' (offline right now)'}. browser_* tools from this client now drive this machine.`
			);
		}
	);
}
