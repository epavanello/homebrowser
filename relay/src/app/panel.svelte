<script lang="ts">
	import ExternalLink from '@lucide/svelte/icons/external-link';
	import type { App } from '@modelcontextprotocol/ext-apps/app-with-deps';
	import LiveView from '#lib/components/live/live-view.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Tooltip from '#lib/components/ui/tooltip/index.js';

	let { app }: { app: App } = $props();

	let siteUrl = $state('');
	let machine = $state<{ name: string; slug: string } | null>(null);

	async function getSocketUrl(): Promise<string> {
		const result = await app.callServerTool({ name: 'live_session', arguments: {} });
		const data = result.structuredContent as
			{ socketUrl?: string; origin?: string; machine?: { name: string; slug: string } } | undefined;
		if (result.isError || !data?.socketUrl)
			throw new Error('The relay did not open a live session.');
		siteUrl = data.origin ?? siteUrl;
		machine = data.machine ?? machine;
		return data.socketUrl;
	}

	/** Full screen inside the chat, when the host offers it (MCP Apps display modes) */
	async function hostFullscreen(on: boolean): Promise<boolean> {
		const modes = app.getHostContext()?.availableDisplayModes ?? [];
		const wanted = on ? 'fullscreen' : 'inline';
		if (!modes.includes(wanted)) return on;
		const result = await app.requestDisplayMode({ mode: wanted });
		return result.mode === 'fullscreen';
	}

	const openSite = () =>
		siteUrl && machine && app.openLink({ url: `${siteUrl}/m/${machine.slug}/live` });
</script>

<Tooltip.Provider delayDuration={300}>
	<div class="flex flex-col">
		<div class="flex items-center justify-between gap-2 px-2 pt-2 text-xs text-muted-foreground">
			<span class="font-medium text-foreground">{machine?.name ?? 'Browser'} · live</span>
			{#if siteUrl}
				<Button variant="ghost" size="xs" icon={ExternalLink} onclick={openSite}
					>Open full screen</Button
				>
			{/if}
		</div>
		<LiveView variant="panel" {getSocketUrl} {siteUrl} {hostFullscreen} />
	</div>
</Tooltip.Provider>
