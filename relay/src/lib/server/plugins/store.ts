/**
 * The plugins an owner has, from two places:
 * - **community** plugins, published in the repository (`plugins/`, see `./community.ts`): read
 *   only, the same for every relay, enabled until the owner disables them;
 * - the owner's **own** plugins, in the database: one row per plugin, one immutable row per
 *   saved version. Agents add versions (`plugin_save`); the owner activates, disables, edits and
 *   deletes them on the site.
 * A community **draft** (`"draft": true` in its manifest) is off until the owner enables it: with
 * no row, or a row created by something else than the owner's choice, it stays disabled.
 * A version saved under a community plugin's name is a **fork**: the community version keeps
 * running until the owner activates one of theirs, and deleting the fork brings it back.
 */
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { db } from '#lib/server/db/index.ts';
import { plugin, pluginVersion, type PluginAuthor } from '#lib/server/db/schema/index.ts';
import type { PluginCategory } from '#lib/plugins/manifest.ts';
import { communityPlugin, communityPlugins, isDraft, type CommunityPlugin } from './community.ts';
import type { PluginDraft, PluginExample } from './draft.ts';
import type { JsonSchema } from './schemas.ts';

export { draftProblems, MAX_CODE_CHARS, PLUGIN_NAME, type PluginDraft } from './draft.ts';

export type Plugin = typeof plugin.$inferSelect;
export type PluginVersion = typeof pluginVersion.$inferSelect;

/** A version: a number for the owner's own, `community` for the repository's */
export type VersionRef = number | 'community';
export type PluginSource = 'community' | 'own' | 'fork';
export type PluginState = 'active' | 'review' | 'draft' | 'disabled';

/** One plugin as the owner sees it: its database row (if any) and its community version (if any) */
export type Entry = { name: string; row: Plugin | null; community: CommunityPlugin | null };

/** A version's content, wherever it lives */
export type Spec = {
	ref: VersionRef;
	/** `v3` or `community v2` */
	label: string;
	title: string;
	description: string;
	hosts: string[];
	inputSchema: JsonSchema;
	outputSchema: JsonSchema | null;
	view: Record<string, unknown> | null;
	example: PluginExample | null;
	code: string;
	author: PluginAuthor | 'community';
	/** The agent that saved it, or the community author */
	authorName: string | null;
	note: string | null;
	basedOn: string | null;
	createdAt: Date | null;
};

/** What the directory and the cards show besides the spec (community plugins only) */
export type Listing = {
	category: PluginCategory | null;
	tags: string[];
	accent: string | null;
	prompts: string[];
	author: { name: string; github?: string } | null;
	communityVersion: number | null;
};

export const sourceOf = (entry: Entry): PluginSource =>
	!entry.community ? 'own' : entry.row && entry.row.latestVersion > 0 ? 'fork' : 'community';

/** The version `plugin_run` uses */
export function runnableRef(entry: Entry): VersionRef | null {
	if (entry.row?.activeVersion != null) return entry.row.activeVersion;
	if (entry.community) return 'community';
	return entry.row && entry.row.latestVersion > 0 ? entry.row.latestVersion : null;
}

/**
 * Whether agents may run it: the owner's switch when they have a row, otherwise the default of
 * its kind (community drafts start disabled, everything else enabled)
 */
export const isDisabled = (entry: Pick<Entry, 'row' | 'community'>): boolean =>
	entry.row ? entry.row.disabled : isDraft(entry.community);

/** A community draft: untested, off until the owner enables it */
export const isCommunityDraft = (entry: Pick<Entry, 'community'>) => isDraft(entry.community);

/** `active`, `review` (a newer version of theirs waits), `draft` (never activated), `disabled` */
export function stateOf(entry: Entry): PluginState {
	const { row } = entry;
	if (isDisabled(entry)) return 'disabled';
	if (!row || row.latestVersion === 0) return 'active';
	if (row.activeVersion === null) return entry.community ? 'review' : 'draft';
	return row.latestVersion > row.activeVersion ? 'review' : 'active';
}

/** The words agents read about a plugin's state */
export function statusLine(entry: Entry): string {
	const { row } = entry;
	const draft = isCommunityDraft(entry)
		? ' draft (untested; the owner enables it on the relay)'
		: '';
	if (isDisabled(entry)) return `disabled${draft}`;
	const community = entry.community
		? `community${draft ? ' draft' : ''} v${entry.community.manifest.version}`
		: '';
	if (!row || row.latestVersion === 0) return `active ${community}`;
	if (row.activeVersion === null) {
		return entry.community
			? `active ${community}, the owner's fork v${row.latestVersion} awaits review`
			: `draft v${row.latestVersion}, not reviewed by the owner`;
	}
	const fork = entry.community ? ` (fork of ${community})` : '';
	return row.latestVersion > row.activeVersion
		? `active v${row.activeVersion}${fork}, v${row.latestVersion} awaiting the owner's review`
		: `active v${row.activeVersion}${fork}`;
}

export function communitySpec(community: CommunityPlugin): Spec {
	const { manifest } = community;
	return {
		ref: 'community',
		label: `community v${manifest.version}`,
		title: manifest.title,
		description: manifest.description,
		hosts: manifest.hosts,
		inputSchema: manifest.inputSchema,
		outputSchema: manifest.outputSchema ?? null,
		view: (manifest.view as Record<string, unknown> | undefined) ?? null,
		example: manifest.example
			? { input: manifest.example.input, output: manifest.example.output }
			: null,
		code: community.code,
		author: 'community',
		authorName: manifest.author.name,
		note: null,
		basedOn: null,
		createdAt: null
	};
}

function versionSpec(version: PluginVersion): Spec {
	return {
		ref: version.version,
		label: `v${version.version}`,
		title: version.title,
		description: version.description,
		hosts: version.hosts,
		inputSchema: version.inputSchema,
		outputSchema: version.outputSchema,
		view: version.view,
		example: version.example,
		code: version.code,
		author: version.author,
		authorName: version.clientName,
		note: version.note,
		basedOn: version.basedOn,
		createdAt: version.createdAt
	};
}

export function listingOf(entry: Entry): Listing {
	const manifest = entry.community?.manifest;
	return {
		category: manifest?.category ?? null,
		tags: manifest?.tags ?? [],
		accent: manifest?.accent ?? null,
		prompts: manifest?.prompts ?? [],
		author: manifest?.author ?? null,
		communityVersion: manifest?.version ?? null
	};
}

/** Every plugin of the owner with the version that runs, by name; `query` filters by words */
export async function listPlugins(
	userId: string,
	query?: string
): Promise<{ entry: Entry; spec: Spec }[]> {
	const rows = await db
		.select({ plugin, version: pluginVersion })
		.from(plugin)
		.leftJoin(
			pluginVersion,
			and(
				eq(pluginVersion.pluginId, plugin.id),
				eq(pluginVersion.version, sql`coalesce(${plugin.activeVersion}, ${plugin.latestVersion})`)
			)
		)
		.where(eq(plugin.userId, userId))
		.orderBy(asc(plugin.name));
	const byName = new Map(rows.map((row) => [row.plugin.name, row]));
	const names = new Set([...byName.keys(), ...communityPlugins().keys()]);
	const all: { entry: Entry; spec: Spec }[] = [];
	for (const name of [...names].sort()) {
		const found = byName.get(name);
		const entry: Entry = { name, row: found?.plugin ?? null, community: communityPlugin(name) };
		const ref = runnableRef(entry);
		const spec =
			ref === 'community' && entry.community
				? communitySpec(entry.community)
				: found?.version
					? versionSpec(found.version)
					: null;
		if (spec) all.push({ entry, spec });
	}
	const words = (query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
	if (!words.length) return all;
	return all.filter(({ entry, spec }) => {
		const listing = listingOf(entry);
		const haystack = [
			entry.name,
			spec.title,
			spec.description,
			...spec.hosts,
			...listing.tags,
			listing.category ?? ''
		]
			.join(' ')
			.toLowerCase();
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
		({ entry, spec }) => !isDisabled(entry) && coversHost(spec.hosts, host.toLowerCase())
	);
}

/** One line per enabled plugin, for the server instructions (at most `max`) */
export async function pluginCatalog(userId: string, max = 20): Promise<string> {
	const rows = (await listPlugins(userId)).filter(({ entry }) => !isDisabled(entry));
	if (!rows.length) return '';
	const lines = rows
		.slice(0, max)
		.map(({ entry, spec }) => `- ${entry.name} (${spec.hosts.join(', ')}): ${spec.title}`);
	if (rows.length > max) lines.push(`- … and ${rows.length - max} more: plugin_search`);
	return `\n\nSaved plugins (plugin_describe shows input and output):\n${lines.join('\n')}`;
}

async function getRow(userId: string, name: string) {
	const [row] = await db
		.select()
		.from(plugin)
		.where(and(eq(plugin.userId, userId), eq(plugin.name, name)))
		.limit(1);
	return row ?? null;
}

/** A plugin of the owner (their own, a fork or a community plugin), or null */
export async function getPlugin(userId: string, name: string): Promise<Entry | null> {
	const row = await getRow(userId, name);
	const community = communityPlugin(name);
	if (!community && (!row || row.latestVersion === 0)) return null;
	return { name, row, community };
}

/** A version of a plugin: `community`, or one of the owner's */
export async function getSpec(entry: Entry, ref: VersionRef): Promise<Spec | null> {
	if (ref === 'community') return entry.community ? communitySpec(entry.community) : null;
	if (!entry.row) return null;
	const [row] = await db
		.select()
		.from(pluginVersion)
		.where(and(eq(pluginVersion.pluginId, entry.row.id), eq(pluginVersion.version, ref)))
		.limit(1);
	return row ? versionSpec(row) : null;
}

/** The owner's versions, newest first (none for a community plugin they did not fork) */
export async function listVersions(entry: Entry) {
	if (!entry.row) return [];
	return db
		.select()
		.from(pluginVersion)
		.where(eq(pluginVersion.pluginId, entry.row.id))
		.orderBy(desc(pluginVersion.version));
}

/** The row holding the owner's settings for `name`, created (with no versions) if needed */
async function ensureRow(userId: string, name: string): Promise<Plugin> {
	await db
		.insert(plugin)
		.values({
			userId,
			name,
			latestVersion: 0,
			activeVersion: null,
			disabled: isDraft(communityPlugin(name))
		})
		.onConflictDoNothing();
	return (await getRow(userId, name))!;
}

/**
 * Stores a new version. An agent's version never becomes active by itself; the owner's does
 * (they wrote or reviewed it). Under a community plugin's name, it starts (or continues) a fork.
 */
export async function saveVersion(input: {
	userId: string;
	draft: PluginDraft;
	author: PluginAuthor;
	clientName: string | null;
	basedOn?: string | null;
}): Promise<{ plugin: Plugin; version: number; created: boolean; fork: boolean }> {
	const { draft } = input;
	const community = communityPlugin(draft.name);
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
					activeVersion: activate ? version : null,
					// A fork does not switch a community draft on: the owner does
					disabled: isDraft(community)
				})
				.returning()) as [Plugin];
		}
		const basedOn =
			input.basedOn ??
			(version === 1 && community ? `community@${community.manifest.version}` : null);
		await tx.insert(pluginVersion).values({
			pluginId: row.id,
			version,
			title: draft.title.trim(),
			description: draft.description.trim(),
			hosts: draft.hosts.map((host) => host.toLowerCase()),
			inputSchema: draft.inputSchema,
			outputSchema: draft.outputSchema,
			view: draft.view,
			example: draft.example,
			code: draft.code,
			author: input.author,
			clientName: input.clientName,
			basedOn,
			note: draft.note?.slice(0, 500) ?? null
		});
		return {
			plugin: row,
			version,
			created: !existing && !community,
			fork: Boolean(community)
		};
	});
}

/** The owner picks the version `plugin_run` uses (`community`: back to the repository's) */
export async function activateVersion(userId: string, name: string, ref: VersionRef) {
	const entry = await getPlugin(userId, name);
	if (!entry || !(await getSpec(entry, ref))) throw new Error('Plugin version not found');
	if (!entry.row) return;
	await db
		.update(plugin)
		.set({ activeVersion: ref === 'community' ? null : ref })
		.where(eq(plugin.id, entry.row.id));
}

export async function setDisabled(userId: string, name: string, disabled: boolean) {
	const entry = await getPlugin(userId, name);
	if (!entry) throw new Error('Plugin not found');
	const row = entry.row ?? (await ensureRow(userId, name));
	await db.update(plugin).set({ disabled }).where(eq(plugin.id, row.id));
}

/**
 * Deletes the owner's versions. A plugin of their own is gone; a fork goes back to the community
 * version (settings and statistics kept). A community plugin cannot be deleted, only disabled.
 */
export async function deletePlugin(userId: string, name: string) {
	const entry = await getPlugin(userId, name);
	if (!entry?.row) return;
	if (!entry.community) {
		await db.delete(plugin).where(eq(plugin.id, entry.row.id));
		return;
	}
	await db.transaction(async (tx) => {
		await tx.delete(pluginVersion).where(eq(pluginVersion.pluginId, entry.row!.id));
		await tx
			.update(plugin)
			.set({ latestVersion: 0, activeVersion: null })
			.where(eq(plugin.id, entry.row!.id));
	});
}

/** Run statistics: counts and a short error line, never the data */
export async function recordRun(userId: string, name: string, error: string | null) {
	const row = await ensureRow(userId, name);
	await db
		.update(plugin)
		.set({
			lastRunAt: new Date(),
			lastError: error?.split('\n')[0]?.slice(0, 300) ?? null,
			runCount: sql`${plugin.runCount} + 1`,
			failCount: error ? sql`${plugin.failCount} + 1` : plugin.failCount
		})
		.where(eq(plugin.id, row.id));
}
