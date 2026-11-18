import { command, query } from '$app/server';
import { error } from '@sveltejs/kit';
import { z } from 'zod';
import { blockSchema, type Block } from '#lib/plugin-view/spec.ts';
import { freshDates, sampleFromSchema } from '#lib/plugin-view/sample.ts';
import { record } from '#lib/server/activity.ts';
import { requireUser } from '#lib/server/guards.ts';
import { exampleImages } from '#lib/server/plugins/draft.ts';
import { highlight } from '#lib/server/plugins/highlight.ts';
import { signImages } from '#lib/server/plugins/media.ts';
import { schemaToType } from '#lib/server/plugins/schemas.ts';
import { scriptsConfigured } from '#lib/server/plugins/service.ts';
import {
	activateVersion,
	deletePlugin as remove,
	draftProblems,
	getPlugin as find,
	getSpec,
	isCommunityDraft,
	isDisabled,
	listingOf,
	listPlugins,
	listVersions,
	runnableRef,
	saveVersion,
	setDisabled,
	sourceOf,
	stateOf,
	type Entry,
	type Spec
} from '#lib/server/plugins/store.ts';

const name = z.string().min(1).max(64);
const ref = z.union([z.number().int().positive(), z.literal('community')]);

/** The cards of the plugin list */
export const getPlugins = query(async () => {
	const user = requireUser();
	const rows = await listPlugins(user.id);
	return {
		configured: scriptsConfigured(),
		plugins: rows.map(({ entry, spec }) => {
			const listing = listingOf(entry);
			return {
				name: entry.name,
				title: spec.title,
				description: spec.description,
				hosts: spec.hosts,
				source: sourceOf(entry),
				state: stateOf(entry),
				draft: isCommunityDraft(entry),
				category: listing.category,
				accent: listing.accent,
				author: listing.author?.name ?? null,
				hasView: Boolean(spec.view),
				runCount: entry.row?.runCount ?? 0,
				failCount: entry.row?.failCount ?? 0,
				lastRunAt: entry.row?.lastRunAt ?? null
			};
		})
	};
});

const pretty = (value: unknown) => JSON.stringify(value, null, 2);
const highlighted = (code: string, lang: 'json' | 'typescript') =>
	highlight(code, lang).catch(() => null);

/**
 * The view drawn with the example (or, without one, placeholder data from the output schema).
 * Example images resolve to the community plugin's bundled files, or to signed relay links for
 * the owner's plugins (their hosts only, as in the chat).
 */
function previewOf(entry: Entry, spec: Spec) {
	const parsed = spec.view ? blockSchema.safeParse(spec.view) : null;
	if (!parsed?.success) return null;
	const view: Block = parsed.data;
	if (spec.example) {
		const urls = exampleImages(view, spec.example);
		const images =
			spec.ref === 'community'
				? Object.fromEntries(
						urls
							.filter((url) => entry.community?.media[url])
							.map((url) => [url, entry.community!.media[url]!])
					)
				: signImages(urls, spec.hosts);
		return { view, data: freshDates(spec.example.output), images, sample: false };
	}
	if (!spec.outputSchema) return null;
	return { view, data: freshDates(sampleFromSchema(spec.outputSchema)), images: {}, sample: true };
}

export const getPlugin = query(z.object({ name, version: ref.optional() }), async (input) => {
	const user = requireUser();
	const entry = await find(user.id, input.name);
	const runnable = entry && runnableRef(entry);
	if (!entry || runnable == null) {
		error(404, 'This plugin does not exist.', { code: 'NOT_FOUND' });
	}
	const shown = await getSpec(entry, input.version ?? runnable);
	if (!shown) error(404, 'This version does not exist.', { code: 'NOT_FOUND' });
	const versions = await listVersions(entry);
	const listing = listingOf(entry);
	const row = entry.row;
	const inputSchema = pretty(shown.inputSchema);
	const outputSchema = shown.outputSchema ? pretty(shown.outputSchema) : null;
	const view = shown.view ? pretty(shown.view) : null;
	const example = shown.example ? pretty(shown.example) : null;
	return {
		name: entry.name,
		source: sourceOf(entry),
		state: stateOf(entry),
		disabled: isDisabled(entry),
		/** A community draft: untested, off until the owner enables it */
		draft: isCommunityDraft(entry),
		/** The version that runs: `community` or a number */
		runnable,
		activeVersion: row?.activeVersion ?? null,
		latestVersion: row?.latestVersion ?? 0,
		community: entry.community
			? {
					version: listing.communityVersion!,
					author: listing.author!,
					category: listing.category,
					tags: listing.tags,
					accent: listing.accent,
					prompts: listing.prompts
				}
			: null,
		stats: {
			lastRunAt: row?.lastRunAt ?? null,
			lastError: row?.lastError ?? null,
			runCount: row?.runCount ?? 0,
			failCount: row?.failCount ?? 0
		},
		shown: {
			ref: shown.ref,
			label: shown.label,
			title: shown.title,
			description: shown.description,
			hosts: shown.hosts,
			author: shown.author,
			authorName: shown.authorName,
			note: shown.note,
			basedOn: shown.basedOn,
			createdAt: shown.createdAt,
			code: shown.code,
			codeHtml: await highlighted(shown.code, 'typescript'),
			inputType: schemaToType(shown.inputSchema),
			inputSchema,
			inputSchemaValue: shown.inputSchema,
			inputSchemaHtml: await highlighted(inputSchema, 'json'),
			outputSchema,
			outputSchemaValue: shown.outputSchema,
			outputSchemaHtml: outputSchema ? await highlighted(outputSchema, 'json') : null,
			view,
			viewHtml: view ? await highlighted(view, 'json') : null,
			example,
			exampleHtml: example ? await highlighted(example, 'json') : null,
			preview: previewOf(entry, shown)
		},
		versions: [
			...versions.map((v) => ({
				ref: v.version as number | 'community',
				label: `v${v.version}`,
				author: v.author as string,
				authorName: v.clientName,
				note: v.note,
				basedOn: v.basedOn,
				createdAt: v.createdAt as Date | null
			})),
			...(entry.community
				? [
						{
							ref: 'community' as const,
							label: `community v${entry.community.manifest.version}`,
							author: 'community',
							authorName: entry.community.manifest.author.name,
							note: 'Published in the Homebrowser repository',
							basedOn: null,
							createdAt: null
						}
					]
				: [])
		]
	};
});

const refresh = (pluginName: string) => {
	void getPlugins().refresh();
	void getPlugin({ name: pluginName }).refresh();
};

const refLabel = (value: number | 'community') =>
	value === 'community' ? 'the community version' : `v${value}`;

/** The owner makes a version the one `plugin_run` uses (`community`: the repository's) */
export const activatePlugin = command(z.object({ name, version: ref }), async (input) => {
	const user = requireUser();
	await activateVersion(user.id, input.name, input.version);
	await record({
		kind: 'plugin',
		action: 'activated',
		detail: `${input.name} ${refLabel(input.version)}`,
		userId: user.id
	});
	refresh(input.name);
});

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

/** Deletes the owner's versions: their own plugin is gone, a fork goes back to the community one */
export const deletePlugin = command(name, async (pluginName) => {
	const user = requireUser();
	await remove(user.id, pluginName);
	await record({ kind: 'plugin', action: 'deleted', detail: pluginName, userId: user.id });
	void getPlugins().refresh();
});

/** The owner edits a version (a community one too: that forks it): a new version, active at once */
export const editPlugin = command(
	z.object({
		name,
		base: ref,
		code: z.string().max(64_000),
		description: z.string().max(2000),
		note: z.string().max(500).optional()
	}),
	async (input) => {
		const user = requireUser();
		const entry = await find(user.id, input.name);
		const base = entry && (await getSpec(entry, input.base));
		if (!entry || !base) error(404, 'This plugin does not exist.', { code: 'NOT_FOUND' });
		const draft = {
			name: entry.name,
			title: base.title,
			description: input.description,
			hosts: base.hosts,
			inputSchema: base.inputSchema,
			outputSchema: base.outputSchema,
			view: base.view,
			example: base.example,
			code: input.code,
			note: input.note?.trim() || `Edited by the owner from ${base.label}`
		};
		const problems = draftProblems(draft);
		if (problems.length) error(400, problems.join(' '), { code: 'INVALID_INPUT' });
		const saved = await saveVersion({
			userId: user.id,
			draft,
			author: 'owner',
			clientName: null,
			basedOn:
				base.ref === 'community' ? `community@${entry.community!.manifest.version}` : base.label
		});
		await record({
			kind: 'plugin',
			action: 'edited',
			detail: `${entry.name} v${saved.version}`,
			userId: user.id
		});
		refresh(entry.name);
		return { version: saved.version };
	}
);
