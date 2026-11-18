/**
 * Community plugins: the folders of `plugins/` at the root of the repository, bundled into the
 * relay at build time (no file access at runtime). Each is a manifest (`plugin.json`, schema in
 * `#lib/plugins/manifest.ts`), a script (`script.ts`) and optional example images (`media/`).
 *
 * They are read only here. An owner disables one, or forks it: a version saved under the same
 * name (by their agent or by them) lives in the database and can be activated over it.
 */
import { manifestSchema, MEDIA_FILE, type PluginManifest } from '#lib/plugins/manifest.ts';
import { draftProblems, exampleImages, type PluginDraft } from './draft.ts';

export type CommunityPlugin = {
	manifest: PluginManifest;
	code: string;
	/** `media/<file>` → data URL, for the example */
	media: Record<string, string>;
};

/** A folder as found on disk (or in the bundle) */
export type CommunityFolder = {
	folder: string;
	manifest: unknown;
	code: string | undefined;
	media: Record<string, string>;
};

const ROOT = '../../../../../plugins/';

function bundledFolders(): CommunityFolder[] {
	const manifests = import.meta.glob<unknown>('../../../../../plugins/*/plugin.json', {
		eager: true,
		import: 'default'
	});
	const scripts = import.meta.glob<string>('../../../../../plugins/*/script.ts', {
		eager: true,
		query: '?raw',
		import: 'default'
	});
	const media = import.meta.glob<string>('../../../../../plugins/*/media/*', {
		eager: true,
		query: '?inline',
		import: 'default'
	});
	return Object.entries(manifests).map(([path, manifest]) => {
		const folder = path.slice(ROOT.length).split('/')[0]!;
		const prefix = `${ROOT}${folder}/`;
		return {
			folder,
			manifest,
			code: scripts[`${prefix}script.ts`],
			media: Object.fromEntries(
				Object.entries(media)
					.filter(([file]) => file.startsWith(`${prefix}media/`))
					.map(([file, url]) => [file.slice(prefix.length), url])
			)
		};
	});
}

/** The plugin as a draft, for the checks every plugin goes through */
export const communityDraft = (plugin: Omit<CommunityPlugin, 'media'>): PluginDraft => ({
	name: plugin.manifest.name,
	title: plugin.manifest.title,
	description: plugin.manifest.description,
	hosts: plugin.manifest.hosts,
	inputSchema: plugin.manifest.inputSchema,
	outputSchema: plugin.manifest.outputSchema ?? null,
	view: (plugin.manifest.view as Record<string, unknown> | undefined) ?? null,
	example: plugin.manifest.example
		? { input: plugin.manifest.example.input, output: plugin.manifest.example.output }
		: null,
	code: plugin.code,
	note: null
});

/** Every problem of a folder: the manifest, the relay's plugin checks, the example's images */
export function folderProblems(found: CommunityFolder): {
	plugin: CommunityPlugin | null;
	problems: string[];
} {
	const parsed = manifestSchema.safeParse(found.manifest);
	if (!parsed.success) {
		return {
			plugin: null,
			problems: parsed.error.issues.map(
				(issue) => `plugin.json ${issue.path.join('.') || '(root)'}: ${issue.message}`
			)
		};
	}
	const problems: string[] = [];
	const manifest = parsed.data;
	if (manifest.name !== found.folder) {
		problems.push(`name: "${manifest.name}" must equal the folder name "${found.folder}".`);
	}
	if (found.code === undefined) problems.push('script.ts: missing.');
	const plugin = { manifest, code: found.code ?? '', media: found.media };
	problems.push(...draftProblems(communityDraft(plugin)));
	for (const file of Object.keys(found.media)) {
		if (!MEDIA_FILE.test(file))
			problems.push(`${file}: media files are .svg, .png, .jpg or .webp.`);
	}
	for (const image of exampleImages(manifest.view, manifest.example ?? null)) {
		if (!(image in found.media)) {
			problems.push(
				`example: the view shows "${image}", which is not a file of media/ (examples use bundled images only).`
			);
		}
	}
	return { plugin: problems.length ? null : plugin, problems };
}

let loaded: Map<string, CommunityPlugin> | null = null;

/** The valid community plugins by name; an invalid folder is skipped (and logged), never fatal */
export function communityPlugins(): Map<string, CommunityPlugin> {
	if (loaded) return loaded;
	loaded = new Map();
	for (const found of bundledFolders()) {
		const { plugin, problems } = folderProblems(found);
		if (plugin) loaded.set(plugin.manifest.name, plugin);
		else console.error(`Community plugin ${found.folder} skipped:\n- ${problems.join('\n- ')}`);
	}
	return loaded;
}

export const communityPlugin = (name: string) => communityPlugins().get(name) ?? null;

/** A draft (`"draft": true`): bundled, but off until the owner enables it, and never public */
export const isDraft = (plugin: CommunityPlugin | null | undefined) =>
	plugin?.manifest.draft === true;

/** The community plugins anyone may see (the directory, the landing, the sitemap): no drafts */
export const publicCommunityPlugins = () =>
	[...communityPlugins().values()].filter((plugin) => !isDraft(plugin));
