import { ORIGIN } from '$app/env/private';
import { brand } from '#lib/brand.ts';
import { connect, faq, features, LICENSE, security, steps } from '../content.ts';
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
