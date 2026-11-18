/**
 * The public plugin directory (`/directory`): community plugins as anyone may see them, with
 * their example drawn by their view (drafts never appear). Only repository content is read here (`communityPlugins`),
 * never the database, so these pages need no user.
 */
import { blockSchema } from '#lib/plugin-view/spec.ts';
import { freshDates } from '#lib/plugin-view/sample.ts';
import { exampleImages } from './draft.ts';
import {
	isDraft,
	publicCommunityPlugins,
	communityPlugins,
	type CommunityPlugin
} from './community.ts';
import { highlight } from './highlight.ts';
import { schemaToType } from './schemas.ts';

/** What a card of the directory shows: facts, prompts and the example drawn by the view */
export type DirectoryEntry = ReturnType<typeof entryOf>;

const entryOf = (plugin: CommunityPlugin) => ({
	...factsOf(plugin),
	preview: previewOf(plugin)
});

const factsOf = ({ manifest }: CommunityPlugin) => ({
	name: manifest.name,
	version: manifest.version,
	title: manifest.title,
	description: manifest.description,
	category: manifest.category,
	tags: manifest.tags ?? [],
	author: manifest.author,
	accent: manifest.accent ?? null,
	hosts: manifest.hosts,
	prompts: manifest.prompts ?? [],
	hasView: Boolean(manifest.view)
});

/**
 * The example drawn with the view, as in the chat: images are the plugin's bundled files (data
 * URLs, nothing is fetched from its site), dates are moved to the last hour or so.
 */
export function previewOf({ manifest, media }: CommunityPlugin) {
	const parsed = manifest.view ? blockSchema.safeParse(manifest.view) : null;
	if (!parsed?.success || !manifest.example) return null;
	const view = parsed.data;
	const images = Object.fromEntries(
		exampleImages(view, manifest.example)
			.filter((url) => media[url])
			.map((url) => [url, media[url]!])
	);
	return { view, data: freshDates(manifest.example.output), images };
}

/** Plugins with an example first (they show best), then by name */
const sorted = (plugins: CommunityPlugin[]) =>
	plugins.toSorted(
		(a, b) =>
			Number(Boolean(b.manifest.example)) - Number(Boolean(a.manifest.example)) ||
			a.manifest.name.localeCompare(b.manifest.name)
	);

/** Every public community plugin (drafts are left out), as cards */
export const directoryEntries = () => sorted(publicCommunityPlugins()).map(entryOf);

/** A few plugins with their preview, for the landing */
export const showcase = (count = 3) =>
	directoryEntries()
		.filter((plugin) => plugin.preview)
		.slice(0, count);

const pretty = (value: unknown) => JSON.stringify(value, null, 2);
const highlighted = (code: string, lang: 'json' | 'typescript') =>
	highlight(code, lang).catch(() => null);

/** One plugin's page: card data, preview, code and schemas (highlighted) */
export async function directoryPlugin(name: string) {
	const plugin = communityPlugins().get(name);
	if (!plugin || isDraft(plugin)) return null;
	const { manifest, code } = plugin;
	const inputSchema = pretty(manifest.inputSchema);
	const outputSchema = manifest.outputSchema ? pretty(manifest.outputSchema) : null;
	const example = manifest.example ? pretty(manifest.example) : null;
	return {
		...entryOf(plugin),
		code,
		codeHtml: await highlighted(code, 'typescript'),
		inputType: schemaToType(manifest.inputSchema),
		inputSchema,
		inputSchemaValue: manifest.inputSchema,
		inputSchemaHtml: await highlighted(inputSchema, 'json'),
		outputSchema,
		outputSchemaValue: manifest.outputSchema ?? null,
		outputSchemaHtml: outputSchema ? await highlighted(outputSchema, 'json') : null,
		example,
		exampleHtml: example ? await highlighted(example, 'json') : null
	};
}
