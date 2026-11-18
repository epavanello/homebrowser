import { describe, expect, test, vi } from 'vitest';

vi.mock('#lib/server/db/index.ts', () => ({ db: {} }));

import { manifestSchema } from '#lib/plugins/manifest.ts';
import {
	communityPlugins,
	isDraft,
	publicCommunityPlugins,
	type CommunityPlugin
} from './community.ts';
import { directoryEntries, directoryPlugin, showcase } from './directory.ts';
import { isDisabled, stateOf, statusLine, type Entry, type Plugin } from './store.ts';

const drafts = [...communityPlugins().values()].filter(isDraft);
const published = [...communityPlugins().values()].find((plugin) => !isDraft(plugin))!;
/** A draft built from a published plugin, so the rules hold whatever the repository has */
const draft: CommunityPlugin = { ...published, manifest: { ...published.manifest, draft: true } };

const row = (disabled: boolean): Plugin => ({
	id: 'p1',
	userId: 'u1',
	name: draft.manifest.name,
	activeVersion: null,
	latestVersion: 0,
	disabled,
	createdAt: new Date(),
	updatedAt: new Date(),
	lastRunAt: null,
	lastError: null,
	runCount: 0,
	failCount: 0
});

describe('draft community plugins', () => {
	test('the manifest accepts "draft": true and nothing but a boolean', () => {
		const { $schema: _, ...manifest } = published.manifest;
		expect(manifestSchema.safeParse({ ...manifest, draft: true }).success).toBe(true);
		expect(manifestSchema.safeParse({ ...manifest, draft: 'yes' }).success).toBe(false);
	});

	test('a draft is off by default; the owner switch decides once they have a row', () => {
		const untouched: Entry = { name: draft.manifest.name, row: null, community: draft };
		expect(isDisabled(untouched)).toBe(true);
		expect(stateOf(untouched)).toBe('disabled');
		expect(statusLine(untouched)).toMatch(/^disabled draft/);

		const enabled: Entry = { ...untouched, row: row(false) };
		expect(isDisabled(enabled)).toBe(false);
		expect(stateOf(enabled)).toBe('active');
		expect(statusLine(enabled)).toMatch(/community draft v\d+/);

		expect(isDisabled({ ...untouched, row: row(true) })).toBe(true);

		const other: Entry = { name: published.manifest.name, row: null, community: published };
		expect(isDisabled(other)).toBe(false);
		expect(stateOf(other)).toBe('active');
	});

	test('drafts stay out of the public directory, its pages, the landing and the sitemap source', async () => {
		const names = directoryEntries().map((entry) => entry.name);
		for (const plugin of drafts) {
			expect(names).not.toContain(plugin.manifest.name);
			expect(await directoryPlugin(plugin.manifest.name)).toBeNull();
		}
		expect(names).toContain(published.manifest.name);
		expect(showcase(10).every((entry) => !isDraft(communityPlugins().get(entry.name)))).toBe(true);
		expect(publicCommunityPlugins().every((plugin) => !isDraft(plugin))).toBe(true);
	});
});
