/**
 * The live panel as an MCP App (`ui://` resource rendered by the host in a sandboxed iframe).
 * The HTML is one self-contained file built by `vite.app.config.ts` from `src/app/`; it asks
 * the server for a single-use grant (`live_session`, app-only) and opens a WebSocket to the
 * relay, which its CSP must allow (`connectDomains`).
 */
import { ORIGIN } from '$app/env/private';
import type { McpServer } from '@modelcontextprotocol/server';
import html from './app.generated.html?raw';

export const LIVE_APP_URI = 'ui://homebrowser/live.html';
export const APP_MIME_TYPE = 'text/html;profile=mcp-app';

function appMeta() {
	const socketOrigin = ORIGIN.replace(/^http/, 'ws');
	return {
		ui: {
			csp: { connectDomains: [ORIGIN, socketOrigin], resourceDomains: [] as string[] },
			prefersBorder: true
		}
	};
}

export function registerLiveApp(server: McpServer): void {
	server.registerResource(
		'live',
		LIVE_APP_URI,
		{
			title: 'Live browser',
			description: 'The home browser, live: watch, take over, approve.',
			mimeType: APP_MIME_TYPE,
			_meta: appMeta()
		},
		async (uri) => ({
			contents: [{ uri: uri.href, mimeType: APP_MIME_TYPE, text: html, _meta: appMeta() }]
		})
	);
}
