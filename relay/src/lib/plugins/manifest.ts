/**
 * Community plugins: plugins published in the repository, one folder each under `plugins/`
 * (`plugins/<name>/plugin.json`, `script.ts`, optional `media/`). Anyone can propose one with a
 * pull request; every relay ships them, and each owner can disable them or fork them (their
 * agent saves a version with the same name, kept in the relay's database).
 *
 * This Zod schema is the single source of truth for `plugin.json`:
 * - `relay/scripts/plugins-sdk.ts` turns it into `plugins/plugin.schema.json`, which every
 *   manifest names in `$schema` (editors underline mistakes as you type);
 * - the relay parses manifests with it when it loads them, and a test checks every plugin in the
 *   repository against it (and against the deeper checks: schemas, view, example, script).
 */
import { z } from 'zod';
import { blockSchema } from '#lib/plugin-view/spec.ts';

/** Lowercase, site first: `x.home-timeline`, `amazon.order-status` */
export const PLUGIN_NAME = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/;
export const HOST = /^(\*\.)?([a-z0-9-]+\.)+[a-z0-9-]{2,}$/;

export const PLUGIN_CATEGORIES = [
	'social',
	'news',
	'shopping',
	'travel',
	'work',
	'developer',
	'media',
	'finance',
	'other'
] as const;
export type PluginCategory = (typeof PLUGIN_CATEGORIES)[number];

/** Image files an example may show (`media/<file>` in the plugin's folder) */
export const MEDIA_FILE = /^media\/[a-z0-9][a-z0-9._-]*\.(svg|png|jpe?g|webp)$/;
export const MAX_MEDIA_BYTES = 200_000;

const JSON_SCHEMA_META = 'http://json-schema.org/draft-07/schema#';

/** A JSON Schema object (checked in depth by the relay: it must compile) */
const jsonSchema = (description: string) => z.record(z.string(), z.unknown()).describe(description);

export const manifestSchema = z
	.object({
		$schema: z
			.string()
			.optional()
			.describe('"../plugin.schema.json": lets editors check this file'),
		name: z
			.string()
			.max(64)
			.regex(PLUGIN_NAME)
			.describe(
				'Identifier agents use, site first: "x.home-timeline". Must equal the folder name.'
			),
		version: z
			.number()
			.int()
			.min(1)
			.describe('Bump it in every pull request that changes the plugin (forks record it).'),
		draft: z
			.boolean()
			.optional()
			.describe(
				'true: a draft, bundled but off until each owner enables it, marked "Draft" in the app and left out of the public directory, sitemap and llms.txt. Remove it once the plugin is tested.'
			),
		title: z.string().min(1).max(120).describe('One line: what it does.'),
		description: z
			.string()
			.min(1)
			.max(2000)
			.describe(
				'A few sentences: when to use it, what it returns, its limits. Inputs and outputs are shown from the schemas.'
			),
		category: z.enum(PLUGIN_CATEGORIES).describe('Where the directory lists it.'),
		tags: z
			.array(
				z
					.string()
					.regex(/^[a-z0-9][a-z0-9-]*$/)
					.max(24)
			)
			.max(8)
			.optional()
			.describe('A few lowercase words for search: "timeline", "feed".'),
		author: z
			.object({
				name: z.string().min(1).max(80).describe('Display name.'),
				github: z
					.string()
					.regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/)
					.optional()
					.describe('GitHub handle, without @.')
			})
			.strict(),
		accent: z
			.string()
			.regex(/^#[0-9a-fA-F]{6}$/)
			.optional()
			.describe('Brand color of the tile, e.g. "#ff4500".'),
		hosts: z
			.array(z.string().regex(HOST))
			.min(1)
			.max(10)
			.describe(
				'Hosts the script may open and read responses from (subdomains included); add image CDNs the view shows.'
			),
		prompts: z
			.array(z.string().min(1).max(160))
			.max(6)
			.optional()
			.describe('Things to ask an agent that would use this plugin: "Show me my X timeline".'),
		inputSchema: jsonSchema('JSON Schema of the input, type "object".'),
		outputSchema: jsonSchema(
			'JSON Schema of the result (recommended: results are checked against it).'
		).optional(),
		view: blockSchema
			.optional()
			.describe('How the result is shown as cards, bound to paths of outputSchema.'),
		example: z
			.object({
				input: z.record(z.string(), z.unknown()).optional().describe('An input it accepts.'),
				output: z
					.unknown()
					.describe(
						'An invented result matching outputSchema, drawn with the view on the plugin page. Images: "media/<file>" in this folder.'
					)
			})
			.strict()
			.optional()
			.describe('Sample data (invented, never real people) to preview the view.')
	})
	.strict();

export type PluginManifest = z.infer<typeof manifestSchema>;

/** `plugins/plugin.schema.json`: what editors validate `plugin.json` files against */
export function manifestJsonSchema(): Record<string, unknown> {
	const generated = z.toJSONSchema(manifestSchema, { target: 'draft-7', io: 'input' });
	// Recursive blocks get a readable name; schemas are checked against the JSON Schema
	// meta-schema (in draft 7 a $ref ignores its siblings, hence the allOf)
	const schema = JSON.parse(JSON.stringify(generated).replaceAll('__schema0', 'block')) as {
		properties: Record<string, Record<string, unknown>>;
	};
	for (const key of ['inputSchema', 'outputSchema']) {
		const { description } = schema.properties[key]!;
		schema.properties[key] = { type: 'object', description, allOf: [{ $ref: JSON_SCHEMA_META }] };
	}
	return {
		...schema,
		$id: 'https://homebrowser.dev/plugin.schema.json',
		title: 'Homebrowser plugin manifest',
		description:
			'plugins/<name>/plugin.json. Generated from relay/src/lib/plugins/manifest.ts: do not edit by hand.'
	};
}
