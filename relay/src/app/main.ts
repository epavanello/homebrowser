/**
 * The live panel inside the chat (MCP App). The host renders this file in a sandboxed iframe
 * and talks to it over postMessage (`App` from the official ext-apps SDK). The panel asks the
 * relay for a single-use grant through the app-only `live_session` tool (the host forwards it
 * with the user's OAuth token), then opens its own WebSocket to the relay.
 */
import './app.css';
import { App, type McpUiHostContext } from '@modelcontextprotocol/ext-apps/app-with-deps';
import { mount } from 'svelte';
import Panel from './panel.svelte';

const app = new App(
	{ name: 'homebrowser-live', version: '0.1.0' },
	{ availableDisplayModes: ['inline', 'fullscreen'] },
	{ autoResize: true }
);

const applyTheme = (context: McpUiHostContext | undefined) => {
	if (context?.theme) document.documentElement.classList.toggle('dark', context.theme === 'dark');
};
app.onhostcontextchanged = (context) => applyTheme(context as McpUiHostContext);

await app.connect();
applyTheme(app.getHostContext());

mount(Panel, { target: document.getElementById('app')!, props: { app } });
