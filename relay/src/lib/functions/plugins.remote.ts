import { command, query } from '$app/server';
import { error } from '@sveltejs/kit';
import { z } from 'zod';
import { record } from '#lib/server/activity.ts';
import { requireUser } from '#lib/server/guards.ts';
import { schemaToType } from '#lib/server/plugins/schemas.ts';
import { scriptsConfigured } from '#lib/server/plugins/service.ts';
import {
	activateVersion,
	deletePlugin as remove,
	draftProblems,
	getPlugin as find,
	getVersion,
	listPlugins,
	listVersions,
	runnableVersion,
	saveVersion,
	setDisabled,
	type Plugin
} from '#lib/server/plugins/store.ts';
import { highlight } from '#lib/server/plugins/highlight.ts';

const name = z.string().min(1).max(64);

/** `active`, `review` (a newer version waits), `draft` (never activated) or `disabled` */
function stateOf(row: Plugin): 'active' | 'review' | 'draft' | 'disabled' {
	if (row.disabled) return 'disabled';
	if (row.activeVersion === null) return 'draft';
	return row.latestVersion > row.activeVersion ? 'review' : 'active';
}

export const getPlugins = query(async () => {
	const user = requireUser();
	const rows = await listPlugins(user.id);
	return {
		configured: scriptsConfigured(),
		plugins: rows.map(({ plugin, version }) => ({
			name: plugin.name,
			title: version.title,
			hosts: version.hosts,
			state: stateOf(plugin),
			updatedAt: plugin.updatedAt,
			runCount: plugin.runCount,
			failCount: plugin.failCount
		}))
	};
});

export const getPlugin = query(
	z.object({ name, version: z.number().int().positive().optional() }),
	async (input) => {
		const user = requireUser();
		const row = await find(user.id, input.name);
		if (!row) error(404, 'This plugin does not exist.', { code: 'NOT_FOUND' });
		const shown = await getVersion(row.id, input.version ?? runnableVersion(row));
		if (!shown) error(404, 'This version does not exist.', { code: 'NOT_FOUND' });
		const versions = await listVersions(row.id);
		return {
			name: row.name,
			state: stateOf(row),
			disabled: row.disabled,
			activeVersion: row.activeVersion,
			latestVersion: row.latestVersion,
			runnableVersion: runnableVersion(row),
			lastRunAt: row.lastRunAt,
			lastError: row.lastError,
			runCount: row.runCount,
			failCount: row.failCount,
			shown: {
				version: shown.version,
				title: shown.title,
				description: shown.description,
				hosts: shown.hosts,
				inputSchema: JSON.stringify(shown.inputSchema, null, 2),
				inputSchemaValue: shown.inputSchema,
				inputSchemaHtml: await highlight(JSON.stringify(shown.inputSchema, null, 2), 'json').catch(
					() => null
				),
				inputType: schemaToType(shown.inputSchema),
				outputSchema: shown.outputSchema ? JSON.stringify(shown.outputSchema, null, 2) : null,
				outputSchemaValue: shown.outputSchema,
				outputSchemaHtml: shown.outputSchema
					? await highlight(JSON.stringify(shown.outputSchema, null, 2), 'json').catch(() => null)
					: null,
				view: shown.view ? JSON.stringify(shown.view, null, 2) : null,
				viewHtml: shown.view
					? await highlight(JSON.stringify(shown.view, null, 2), 'json').catch(() => null)
					: null,
				code: shown.code,
				codeHtml: await highlight(shown.code, 'typescript').catch(() => null),
				author: shown.author,
				clientName: shown.clientName,
				note: shown.note,
				createdAt: shown.createdAt
			},
			versions: versions.map((v) => ({
				version: v.version,
				author: v.author,
				clientName: v.clientName,
				note: v.note,
				createdAt: v.createdAt
			}))
		};
	}
);

const refresh = (pluginName: string) => {
	void getPlugins().refresh();
	void getPlugin({ name: pluginName }).refresh();
};

/** The owner makes a version the one `plugin_run` uses */
export const activatePlugin = command(
	z.object({ name, version: z.number().int().positive() }),
	async (input) => {
		const user = requireUser();
		await activateVersion(user.id, input.name, input.version);
		await record({
			kind: 'plugin',
			action: 'activated',
			detail: `${input.name} v${input.version}`,
			userId: user.id
		});
		refresh(input.name);
	}
);

export const setPluginDisabled = command(
	z.object({ name, disabled: z.boolean() }),
	async (input) => {
		const user = requireUser();
		await setDisabled(user.id, input.name, input.disabled);
		await record({
			kind: 'plugin',
			action: input.disabled ? 'disabled' : 'enabled',
			detail: input.name,
			userId: user.id
		});
		refresh(input.name);
	}
);

export const deletePlugin = command(name, async (pluginName) => {
	const user = requireUser();
	await remove(user.id, pluginName);
	await record({ kind: 'plugin', action: 'deleted', detail: pluginName, userId: user.id });
	void getPlugins().refresh();
});

/** The owner edits a version: saved as a new version, active right away */
export const editPlugin = command(
	z.object({
		name,
		baseVersion: z.number().int().positive(),
		code: z.string().max(64_000),
		description: z.string().max(2000),
		note: z.string().max(500).optional()
	}),
	async (input) => {
		const user = requireUser();
		const row = await find(user.id, input.name);
		const base = row && (await getVersion(row.id, input.baseVersion));
		if (!row || !base) error(404, 'This plugin does not exist.', { code: 'NOT_FOUND' });
		const draft = {
			name: row.name,
			title: base.title,
			description: input.description,
			hosts: base.hosts,
			inputSchema: base.inputSchema,
			outputSchema: base.outputSchema,
			view: base.view,
			code: input.code,
			note: input.note?.trim() || `Edited by the owner from v${base.version}`
		};
		const problems = draftProblems(draft);
		if (problems.length) error(400, problems.join(' '), { code: 'INVALID_INPUT' });
		const saved = await saveVersion({ userId: user.id, draft, author: 'owner', clientName: null });
		await record({
			kind: 'plugin',
			action: 'edited',
			detail: `${row.name} v${saved.version}`,
			userId: user.id
		});
		refresh(row.name);
		return { version: saved.version };
	}
);
