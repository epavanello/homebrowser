<script lang="ts">
	import RelativeTime from './relative-time.svelte';
	import StatusBadge from './status-badge.svelte';
	import { humanize } from './status.ts';

	/** The activity log as a compact list: when, what, outcome */
	type Item = {
		id: string;
		at: Date;
		kind: string;
		action: string;
		detail: string;
		outcome: string;
		clientName: string | null;
	};
	let { items }: { items: Item[] } = $props();
</script>

{#if items.length === 0}
	<p class="p-4 text-sm text-muted-foreground">Nothing yet.</p>
{:else}
	<ul class="divide-y text-sm" data-slot="activity-list">
		{#each items as item (item.id)}
			<li class="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2">
				<span class="w-20 shrink-0 text-xs text-muted-foreground"
					><RelativeTime value={item.at} /></span
				>
				<span class="font-medium">{humanize(item.kind)} · {humanize(item.action)}</span>
				<span class="min-w-0 flex-1 truncate text-muted-foreground" title={item.detail}
					>{item.detail}</span
				>
				{#if item.clientName}<span class="text-xs text-muted-foreground">{item.clientName}</span
					>{/if}
				{#if item.outcome !== 'ok'}<StatusBadge status={item.outcome} />{/if}
			</li>
		{/each}
	</ul>
{/if}
