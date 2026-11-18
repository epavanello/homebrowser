/**
 * The result of `plugin_run` inside the chat (MCP App), drawn with the plugin's view. The host
 * hands the tool result over postMessage; the panel only renders it. Images come from the relay
 * (signed links), links open through the host.
 */
import './app.css';
import { App, type McpUiHostContext } from '@modelcontextprotocol/ext-apps/app-with-deps';
import { mount } from 'svelte';
import { VIEW_META_KEY, type ViewPayload } from '#lib/plugin-view/spec.ts';
import { viewState as state } from './state.svelte.ts';
import ViewApp from './view-app.svelte';

const app = new App(
	{ name: 'homebrowser-plugin-view', version: '0.1.0' },
	{ availableDisplayModes: ['inline', 'fullscreen'] },
	{ autoResize: true }
);

app.addEventListener('toolresult', (result) => {
	const meta = result._meta?.[VIEW_META_KEY] as ViewPayload | undefined;
	// structuredContent: results from a relay older than the _meta payload
	state.payload = meta ?? (result.structuredContent as ViewPayload | undefined) ?? null;
});

const applyTheme = (context: McpUiHostContext | undefined) => {
	if (context?.theme) document.documentElement.classList.toggle('dark', context.theme === 'dark');
};
app.onhostcontextchanged = (context) => applyTheme(context as McpUiHostContext);

await app.connect();
applyTheme(app.getHostContext());

mount(ViewApp, {
	target: document.getElementById('app')!,
	props: { state, openLink: (url: string) => void app.openLink({ url }) }
});
