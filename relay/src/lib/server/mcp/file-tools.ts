/**
 * `file_stage`: an image or video the agent has (in its own sandbox, or at a link the browser
 * cannot use as is) becomes a short-lived https URL on the relay, which scripts and plugins pass
 * to `locator.setInputFiles` (the daemon downloads only public https URLs). See `staged.ts`.
 */
import { ORIGIN } from '$app/env/private';
import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { record } from '#lib/server/activity.ts';
import {
	FILE_TTL_MS,
	MAX_INLINE_BYTES,
	PUT_TTL_MS,
	StageError,
	stageBytes,
	stageFromUrl,
	stageSlot,
	type Staged
} from '#lib/server/staged.ts';
import type { McpRequestContext } from './endpoint.ts';

const text = (value: string): CallToolResult => ({ content: [{ type: 'text', text: value }] });
const failure = (value: string): CallToolResult => ({
	isError: true,
	content: [{ type: 'text', text: value }]
});

const minutes = (ms: number) => `${Math.round(ms / 60_000)} min`;

const ready = (staged: Staged) =>
	text(
		[
			`Staged: ${staged.url}`,
			`${staged.contentType}, ${staged.bytes.toLocaleString('en')} bytes. The link works for ${minutes(staged.expiresAt - Date.now())}, then the file is deleted.`,
			'',
			'Pass this URL wherever a file URL is taken: a plugin input such as x.post posts[].media[].url, or locator.setInputFiles(url) in script_run.'
		].join('\n')
	);

export function registerFileTools(server: McpServer, ctx: McpRequestContext): void {
	server.registerTool(
		'file_stage',
		{
			title: 'Stage a file for upload',
			description: `Make an image or video you have into a short-lived https URL on the relay, for plugins and scripts that upload files (x.post media, locator.setInputFiles): the owner's browser only uploads files it downloads from public https URLs. Three ways:
- data: the file in base64 (at most ${MAX_INLINE_BYTES / 1024} KB);
- url: a public https link the relay downloads (for hosts that serve media with a generic type, e.g. a GitHub raw link);
- neither: returns a PUT link (valid ${minutes(PUT_TTL_MS)}) your shell uploads to, for files up to 512 MB: curl -sS -T ./clip.mp4 "<link>" prints JSON whose url is the staged file.
The type is read from the bytes (jpeg, png, gif, webp, heic, avif, mp4, mov, webm, m4v; no SVG or HTML). A staged file is deleted ${minutes(FILE_TTL_MS)} after it arrives.`,
			inputSchema: z.object({
				data: z
					.string()
					.max(Math.ceil((MAX_INLINE_BYTES * 4) / 3) + 8)
					.optional()
					.describe('The file in base64 (no data: prefix)'),
				url: z.string().max(2000).optional().describe('Public https URL the relay downloads')
			}),
			annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true }
		},
		async ({ data, url }) => {
			if (data && url) return failure('Give data or url, not both (or neither for a PUT link).');
			try {
				if (data) {
					const clean = data.replace(/^data:[^,]*,/, '').replace(/\s+/g, '');
					if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(clean)) return failure('data is not base64.');
					const staged = await stageBytes(ctx.userId, Buffer.from(clean, 'base64'));
					await log(staged);
					return ready(staged);
				}
				if (url) {
					const staged = await stageFromUrl(ctx.userId, url.trim());
					await log(staged);
					return ready(staged);
				}
				const slot = await stageSlot(ctx.userId);
				return text(
					[
						`Upload the file with an HTTP PUT to this link within ${minutes(PUT_TTL_MS)} (it works once):`,
						slot.put,
						'',
						`For example: curl -sS -T ./clip.mp4 "${slot.put}"`,
						'The answer is JSON: { url, contentType, bytes, expiresAt }. Pass its url wherever a file URL is taken (x.post posts[].media[].url, locator.setInputFiles).',
						`If your environment cannot reach ${ORIGIN}, use data (small files) or url (a public link to the file) instead.`
					].join('\n')
				);
			} catch (cause) {
				if (cause instanceof StageError) return failure(cause.message);
				if (
					cause instanceof Error &&
					/ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN/.test(cause.message)
				) {
					return failure(`Could not download the file: ${cause.message}`);
				}
				console.error('[mcp] file_stage failed', cause instanceof Error ? cause.name : cause);
				return failure('Internal error in the relay. Try again.');
			}
		}
	);

	const log = (staged: Staged) =>
		record({
			kind: 'tool',
			action: 'file_stage',
			detail: `${staged.contentType}, ${staged.bytes} bytes`,
			clientName: ctx.clientName,
			userId: ctx.userId,
			machineName: null
		});
}
