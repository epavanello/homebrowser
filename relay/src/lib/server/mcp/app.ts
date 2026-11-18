/**
 * The live panel as an MCP App (`ui://` resource rendered by the host in a sandboxed iframe).
 * The HTML is one self-contained file built by `vite.app.config.ts` from `src/app/`; it asks
 * the server for a single-use grant (`live_session`, app-only) and opens a WebSocket to the
 * relay, which its CSP must allow (`connectDomains`).
 */
import { ORIGIN } from '$app/env/private';
import type { McpServer } from '@modelcontextprotocol/server';
import { createHash } from 'node:crypto';
import html from './app.generated.html?raw';
import viewHtml from './view.generated.html?raw';

/**
 * Hosts cache `ui://` resources by URI: each build gets its own URI (a hash of the HTML), so a
 * client that reconnects after a deploy loads the new panel instead of a stale one.
 */
const version = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 12);
export const LIVE_APP_URI = `ui://homebrowser/live-${version(html)}.html`;
export const PLUGIN_VIEW_URI = `ui://homebrowser/plugin-view-${version(viewHtml)}.html`;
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
			description: 'The browser, live: watch, take over, approve.',
			mimeType: APP_MIME_TYPE,
			_meta: appMeta()
		},
		async (uri) => ({
			contents: [{ uri: uri.href, mimeType: APP_MIME_TYPE, text: html, _meta: appMeta() }]
		})
	);
}

/**
 * The result of `plugin_run`, drawn with the plugin's view (blocks, no code). Images come only
 * from the relay (`/plugin-media`, signed); the panel opens no other connection.
 */
function viewMeta() {
	return { ui: { csp: { connectDomains: [] as string[], resourceDomains: [ORIGIN] } } };
}

export function registerPluginView(server: McpServer): void {
	server.registerResource(
		'plugin-view',
		PLUGIN_VIEW_URI,
		{
			title: 'Plugin result',
			description: "A plugin's result, drawn with its view.",
			mimeType: APP_MIME_TYPE,
			_meta: viewMeta()
		},
		async (uri) => ({
			contents: [{ uri: uri.href, mimeType: APP_MIME_TYPE, text: viewHtml, _meta: viewMeta() }]
		})
	);
}
