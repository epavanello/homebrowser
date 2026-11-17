<script lang="ts">
	import Monitor from '@lucide/svelte/icons/monitor';
	import Settings2 from '@lucide/svelte/icons/settings-2';
	import { Button } from '#lib/components/ui/button/index.js';
	import RelativeTime from './relative-time.svelte';
	import StatusBadge from './status-badge.svelte';

	/** One home browser in the Machines list: status, what it shows, what waits for the owner */
	type Props = {
		name: string;
		slug: string;
		online: boolean;
		browser: string | null;
		lastConnectedAt: Date | null;
		tabs: { title: string; url: string; active: boolean }[];
		waiting: number;
		liveHref: string;
		detailHref: string;
	};
	let { name, slug, online, browser, lastConnectedAt, tabs, waiting, liveHref, detailHref }: Props =
		$props();

	const active = $derived(tabs.find((tab) => tab.active));
</script>

<article
	class="flex flex-col gap-3 rounded-lg border bg-card p-4 shadow-plate"
	data-slot="machine-card"
>
	<header class="flex items-start justify-between gap-2">
		<div class="flex min-w-0 flex-col">
			<h3 class="truncate font-semibold">{name}</h3>
			<p class="mono text-muted-foreground">{slug}</p>
		</div>
		<div class="flex items-center gap-1.5">
			{#if waiting > 0}<StatusBadge status="pending" label="{waiting} waiting for you" />{/if}
			<StatusBadge status={online ? 'online' : 'offline'} />
		</div>
	</header>
	<p class="min-h-10 text-sm text-muted-foreground">
		{#if online}
			{browser ?? 'Browser'} · {tabs.length} tab{tabs.length === 1 ? '' : 's'}
			{#if active}· <span class="text-foreground">{active.title || active.url}</span>{/if}
		{:else if lastConnectedAt}
			Last seen <RelativeTime value={lastConnectedAt} />
		{:else}
			Never connected: start its daemon with the token.
		{/if}
	</p>
	<div class="flex gap-2">
		{#if online}<Button size="sm" href={liveHref} icon={Monitor}>Live</Button>{/if}
		<Button size="sm" variant="outline" href={detailHref} icon={Settings2}>Details</Button>
	</div>
</article>
