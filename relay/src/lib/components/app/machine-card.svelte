<script lang="ts">
	import Monitor from '@lucide/svelte/icons/monitor';
	import Settings2 from '@lucide/svelte/icons/settings-2';
	import { Button } from '#lib/components/ui/button/index.js';
	import CodeVersion, { type CodeVersionStatus } from './code-version.svelte';
	import RelativeTime from './relative-time.svelte';
	import StatusBadge from './status-badge.svelte';

	/** One machine in the Machines list: status, what it shows, what waits for the owner */
	type Props = {
		name: string;
		slug: string;
		online: boolean;
		browser: string | null;
		/** The connected daemon's code, compared with the relay's */
		daemon: { version: string; comparison: { status: CodeVersionStatus; text: string } } | null;
		lastConnectedAt: Date | null;
		tabs: { title: string; url: string; active: boolean }[];
		waiting: number;
		liveHref: string;
		detailHref: string;
	};
	let {
		name,
		slug,
		online,
		browser,
		daemon,
		lastConnectedAt,
		tabs,
		waiting,
		liveHref,
		detailHref
	}: Props = $props();

	const active = $derived(tabs.find((tab) => tab.active));
	/** patchright reports the bare version number */
	const browserName = (value: string | null) =>
		!value ? 'Browser' : /^\d/.test(value) ? `Chrome ${value}` : value;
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
	<div class="flex min-h-10 flex-col gap-1 text-sm text-muted-foreground">
		<p>
			{#if online}
				{browserName(browser)} · {tabs.length} tab{tabs.length === 1 ? '' : 's'}
				{#if active}· <span class="text-foreground">{active.title || active.url}</span>{/if}
			{:else if lastConnectedAt}
				Last seen <RelativeTime value={lastConnectedAt} />
			{:else}
				Never connected: start its daemon with the token.
			{/if}
		</p>
		{#if online && daemon}
			<CodeVersion label="Daemon" version={daemon.version} comparison={daemon.comparison} />
		{/if}
	</div>
	<div class="flex gap-2">
		{#if online}<Button size="sm" href={liveHref} icon={Monitor}>Live</Button>{/if}
		<Button size="sm" variant="outline" href={detailHref} icon={Settings2}>Details</Button>
	</div>
</article>
