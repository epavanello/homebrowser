/**
 * The plugin archive: one row per plugin, one immutable row per saved version. Agents add
 * versions (`plugin_save`); the owner activates, disables, edits and deletes them on the site.
 * `plugin_run` uses the active version, or the latest one while none was ever activated.
 */
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { db } from '#lib/server/db/index.ts';
import { plugin, pluginVersion, type PluginAuthor } from '#lib/server/db/schema/index.ts';
import { checkView } from '#lib/plugin-view/spec.ts';
import { compileSchema, type JsonSchema } from './schemas.ts';

export type Plugin = typeof plugin.$inferSelect;
export type PluginVersion = typeof pluginVersion.$inferSelect;

export const PLUGIN_NAME = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/;
export const MAX_CODE_CHARS = 64_000;

export type PluginDraft = {
	name: string;
	title: string;
	description: string;
	hosts: string[];
	inputSchema: JsonSchema;
	outputSchema: JsonSchema | null;
	/** How the result is shown (optional); must match outputSchema */
	view: Record<string, unknown> | null;
	code: string;
	note: string | null;
};

/** The version a run uses: the active one, or the latest while none was ever activated */
export const runnableVersion = (row: Plugin) => row.activeVersion ?? row.latestVersion;

/** Checks a draft before it is stored; returns the problems an agent (or the owner) can fix */
export function draftProblems(draft: PluginDraft): string[] {
	const problems: string[] = [];
	if (!PLUGIN_NAME.test(draft.name) || draft.name.length > 64) {
		problems.push(
			'name: lowercase letters and digits, separated by ".", "-" or "_" (e.g. x.timeline).'
		);
	}
	if (!draft.title.trim() || draft.title.length > 120) problems.push('title: 1 to 120 characters.');
	if (!draft.description.trim() || draft.description.length > 2000) {
		problems.push('description: 1 to 2000 characters.');
	}
	if (draft.hosts.length === 0 || draft.hosts.length > 10) problems.push('hosts: 1 to 10 hosts.');
	for (const host of draft.hosts) {
		const name = /^(\*\.)?([a-z0-9-]+\.)+[a-z0-9-]{2,}$/i.test(host);
		const ipv4 = /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
		if (!name && !ipv4 && host !== 'localhost') {
			problems.push(`hosts: "${host}" is not a host name (no scheme or path).`);
		}
	}
	if (!draft.code.trim() || draft.code.length > MAX_CODE_CHARS) {
		problems.push(`code: 1 to ${MAX_CODE_CHARS} characters.`);
	}
	const input = compileSchema(draft.inputSchema, 'inputSchema');
	if (!input.ok) problems.push(input.error);
	else if (draft.inputSchema.type !== 'object')
		problems.push('inputSchema: must have type "object".');
	if (draft.outputSchema) {
		const output = compileSchema(draft.outputSchema, 'outputSchema');
		if (!output.ok) problems.push(output.error);
	}
	if (draft.view) {
		const view = checkView(draft.view, draft.outputSchema);
		if (!view.ok) problems.push(...view.problems);
	}
	return problems;
}

export async function listPlugins(userId: string, query?: string) {
	const rows = await db
		.select({ plugin, version: pluginVersion })
		.from(plugin)
		.innerJoin(
			pluginVersion,
			and(
				eq(pluginVersion.pluginId, plugin.id),
				eq(pluginVersion.version, sql`coalesce(${plugin.activeVersion}, ${plugin.latestVersion})`)
			)
		)
		.where(eq(plugin.userId, userId))
		.orderBy(asc(plugin.name));
	const words = (query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
	if (!words.length) return rows;
	return rows.filter(({ plugin: p, version: v }) => {
		const haystack = [p.name, v.title, v.description, ...v.hosts].join(' ').toLowerCase();
		return words.every((word) => haystack.includes(word));
	});
}

const coversHost = (pluginHosts: string[], host: string) =>
	pluginHosts.some((entry) => {
		const domain = entry.toLowerCase().replace(/^\*\./, '');
		return host === domain || host.endsWith(`.${domain}`);
	});

/** Enabled plugins whose hosts cover `host` (`www.x.com` is covered by `x.com`) */
export async function pluginsForHost(userId: string, host: string) {
	const rows = await listPlugins(userId);
	return rows.filter(
		({ plugin: p, version: v }) => !p.disabled && coversHost(v.hosts, host.toLowerCase())
	);
}

/** One line per enabled plugin, for the server instructions (at most `max`) */
export async function pluginCatalog(userId: string, max = 20): Promise<string> {
	const rows = (await listPlugins(userId)).filter(({ plugin: p }) => !p.disabled);
	if (!rows.length) return '';
	const lines = rows
		.slice(0, max)
		.map(({ plugin: p, version: v }) => `- ${p.name} (${v.hosts.join(', ')}): ${v.title}`);
	if (rows.length > max) lines.push(`- … and ${rows.length - max} more: plugin_search`);
	return `\n\nSaved plugins (plugin_describe shows input and output):\n${lines.join('\n')}`;
}

export async function getPlugin(userId: string, name: string) {
	const [row] = await db
		.select()
		.from(plugin)
		.where(and(eq(plugin.userId, userId), eq(plugin.name, name)))
		.limit(1);
	return row ?? null;
}

export async function getVersion(pluginId: string, version: number) {
	const [row] = await db
		.select()
		.from(pluginVersion)
		.where(and(eq(pluginVersion.pluginId, pluginId), eq(pluginVersion.version, version)))
		.limit(1);
	return row ?? null;
}

export async function listVersions(pluginId: string) {
	return db
		.select()
		.from(pluginVersion)
		.where(eq(pluginVersion.pluginId, pluginId))
		.orderBy(desc(pluginVersion.version));
}

/**
 * Stores a new version. An agent's version never becomes active by itself; the owner's does
 * (they wrote or reviewed it).
 */
export async function saveVersion(input: {
	userId: string;
	draft: PluginDraft;
	author: PluginAuthor;
	clientName: string | null;
}): Promise<{ plugin: Plugin; version: number; created: boolean }> {
	const { draft } = input;
	return db.transaction(async (tx) => {
		const [existing] = await tx
			.select()
			.from(plugin)
			.where(and(eq(plugin.userId, input.userId), eq(plugin.name, draft.name)))
			.limit(1);
		const version = existing ? existing.latestVersion + 1 : 1;
		const activate = input.author === 'owner';
		let row: Plugin;
		if (existing) {
			[row] = (await tx
				.update(plugin)
				.set({
					latestVersion: version,
					...(activate ? { activeVersion: version } : {})
				})
				.where(eq(plugin.id, existing.id))
				.returning()) as [Plugin];
		} else {
			[row] = (await tx
				.insert(plugin)
				.values({
					userId: input.userId,
					name: draft.name,
					latestVersion: version,
					activeVersion: activate ? version : null
				})
				.returning()) as [Plugin];
		}
		await tx.insert(pluginVersion).values({
			pluginId: row.id,
			version,
			title: draft.title.trim(),
			description: draft.description.trim(),
			hosts: draft.hosts.map((host) => host.toLowerCase()),
			inputSchema: draft.inputSchema,
			outputSchema: draft.outputSchema,
			view: draft.view,
			code: draft.code,
			author: input.author,
			clientName: input.clientName,
			note: draft.note?.slice(0, 500) ?? null
		});
		return { plugin: row, version, created: !existing };
	});
}

export async function activateVersion(userId: string, name: string, version: number) {
	const row = await getPlugin(userId, name);
	if (!row || !(await getVersion(row.id, version))) throw new Error('Plugin version not found');
	await db.update(plugin).set({ activeVersion: version }).where(eq(plugin.id, row.id));
}

export async function setDisabled(userId: string, name: string, disabled: boolean) {
	const row = await getPlugin(userId, name);
	if (!row) throw new Error('Plugin not found');
	await db.update(plugin).set({ disabled }).where(eq(plugin.id, row.id));
}

export async function deletePlugin(userId: string, name: string) {
	await db.delete(plugin).where(and(eq(plugin.userId, userId), eq(plugin.name, name)));
}

/** Run statistics: counts and a short error line, never the data */
export async function recordRun(pluginId: string, error: string | null) {
	await db
		.update(plugin)
		.set({
			lastRunAt: new Date(),
			lastError: error?.split('\n')[0]?.slice(0, 300) ?? null,
			runCount: sql`${plugin.runCount} + 1`,
			failCount: error ? sql`${plugin.failCount} + 1` : plugin.failCount
		})
		.where(eq(plugin.id, pluginId));
}
