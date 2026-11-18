/**
 * What makes a plugin valid, wherever it comes from: an agent's `plugin_save`, the owner's edit
 * on the site, or a community plugin in the repository (`plugins/<name>/`). Pure functions, so
 * the community test runs the very checks the relay runs.
 */
import { checkView, viewImages, type Block } from '#lib/plugin-view/spec.ts';
import { HOST, PLUGIN_NAME } from '#lib/plugins/manifest.ts';
import { scriptProblems } from './page-lib.ts';
import { compileSchema, parseValue, type JsonSchema } from './schemas.ts';

export { PLUGIN_NAME };
export const MAX_CODE_CHARS = 64_000;

/** Sample data drawn with the view on the plugin page: invented, never someone's real data */
export type PluginExample = { input?: Record<string, unknown>; output: unknown };

export type PluginDraft = {
	name: string;
	title: string;
	description: string;
	hosts: string[];
	inputSchema: JsonSchema;
	outputSchema: JsonSchema | null;
	/** How the result is shown (optional); must match outputSchema */
	view: Record<string, unknown> | null;
	example: PluginExample | null;
	code: string;
	note: string | null;
};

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
		const ipv4 = /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
		if (!HOST.test(host.toLowerCase()) && !ipv4 && host !== 'localhost') {
			problems.push(`hosts: "${host}" is not a host name (no scheme or path).`);
		}
	}
	if (!draft.code.trim() || draft.code.length > MAX_CODE_CHARS) {
		problems.push(`code: 1 to ${MAX_CODE_CHARS} characters.`);
	} else {
		problems.push(...scriptProblems(draft.code));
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
	if (draft.example) problems.push(...exampleProblems(draft));
	return problems;
}

function exampleProblems(draft: PluginDraft): string[] {
	const problems: string[] = [];
	const example = draft.example!;
	if (JSON.stringify(example).length > 50_000) return ['example: at most 50 KB of JSON.'];
	if (example.input) {
		const input = parseValue(draft.inputSchema, example.input, 'example.input');
		if (!input.ok) problems.push(input.error);
	}
	if (draft.outputSchema) {
		const output = parseValue(draft.outputSchema, example.output, 'example.output');
		if (!output.ok) problems.push(output.error);
	}
	return problems;
}

/** Images the view shows for the example (the page resolves them: bundled files or signed links) */
export function exampleImages(view: unknown, example: PluginExample | null): string[] {
	if (!view || !example) return [];
	return viewImages(view as Block, example.output);
}
