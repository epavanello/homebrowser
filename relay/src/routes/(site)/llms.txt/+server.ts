import { ORIGIN } from '$app/env/private';
import { brand, repo } from '#lib/brand.ts';
import { directoryEntries } from '#lib/server/plugins/directory.ts';
import { directoryPath } from '#lib/server/seo.ts';
import { connect, faq, features, LICENSE, plugins, security, steps } from '../content.ts';
import type { RequestHandler } from './$types';

/** llms.txt (llmstxt.org): what Homebrowser is and how it works, for AI assistants */
export const GET: RequestHandler = () => {
	const list = (items: { title: string; description: string }[]) =>
		items.map((item) => `- ${item.title}: ${item.description}`);
	const body = [
		`# ${brand.name}`,
		'',
		`> ${brand.description} Self-hosted, licensed under ${LICENSE}.`,
		'',
		`- [Overview](${ORIGIN}/): the product page`,
		`- [Plugin directory](${ORIGIN}/directory): community plugins every relay ships`,
		`- [Source code](${brand.repository})`,
		'',
		'## How it works',
		'',
		...steps.map((step, index) => `${index + 1}. ${step.title}: ${step.description}`),
		'',
		'## Features',
		'',
		...list(features),
		'',
		'## Security',
		'',
		...list(security),
		'',
		'## Community plugins',
		'',
		plugins.description,
		'',
		...directoryEntries().map(
			(plugin) => `- [${plugin.name}](${ORIGIN}${directoryPath(plugin.name)}): ${plugin.title}`
		),
		'',
		`Publish one with a pull request to \`plugins/\`: ${repo.pluginGuide}`,
		'',
		'## Connect',
		'',
		`- MCP URL: \`https://<your relay>/mcp\` (Streamable HTTP, OAuth 2.1).`,
		...connect.clients.map((line) => `- ${line}`),
		'',
		'## FAQ',
		'',
		...faq.flatMap((item) => [`### ${item.question}`, '', item.answer, '']),
		''
	].join('\n');
	return new Response(body, {
		headers: {
			'Content-Type': 'text/markdown; charset=utf-8',
			'Cache-Control': 'public, max-age=3600'
		}
	});
};
