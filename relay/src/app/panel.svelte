<script lang="ts">
	import ExternalLink from '@lucide/svelte/icons/external-link';
	import type { App } from '@modelcontextprotocol/ext-apps/app-with-deps';
	import LiveView from '#lib/components/live/live-view.svelte';
	import { Button } from '#lib/components/ui/button/index.js';

	let { app }: { app: App } = $props();

	let siteUrl = $state('');

	async function getSocketUrl(): Promise<string> {
		const result = await app.callServerTool({ name: 'live_session', arguments: {} });
		const data = result.structuredContent as { socketUrl?: string; origin?: string } | undefined;
		if (result.isError || !data?.socketUrl)
			throw new Error('The relay did not open a live session.');
		siteUrl = data.origin ?? siteUrl;
		return data.socketUrl;
	}

	const openSite = () => siteUrl && app.openLink({ url: `${siteUrl}/live` });
</script>

<div class="flex flex-col">
	<div class="flex items-center justify-between gap-2 px-2 pt-2 text-xs text-muted-foreground">
		<span class="font-medium text-foreground">Home browser · live</span>
		{#if siteUrl}
			<Button variant="ghost" size="xs" icon={ExternalLink} onclick={openSite}
				>Open full screen</Button
			>
		{/if}
	</div>
	<LiveView variant="panel" {getSocketUrl} {siteUrl} />
</div>
