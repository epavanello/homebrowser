<script lang="ts" module>
	import type { Snippet } from 'svelte';

	export type KeyValueItem = {
		label: string;
		/** `string[]` renders as a bulleted list (`type: 'list'`) */
		value?: string | number | Date | string[] | null;
		/** How the value renders; `snippet` for anything custom */
		type?: 'text' | 'mono' | 'datetime' | 'status' | 'list';
		copy?: boolean;
		snippet?: Snippet;
	};
</script>

<script lang="ts">
	import { tv, type VariantProps } from 'tailwind-variants';
	import Mono from './mono.svelte';
	import RelativeTime from './relative-time.svelte';
	import StatusBadge from './status-badge.svelte';

	const variants = tv({
		base: 'grid gap-x-6 gap-y-2 text-sm',
		variants: {
			columns: {
				1: 'grid-cols-[minmax(6rem,auto)_minmax(0,1fr)]',
				// Two pairs per row only when the list itself is wide (side panels stay single)
				2: 'grid-cols-[minmax(6rem,auto)_minmax(0,1fr)] @2xl:grid-cols-[minmax(6rem,auto)_minmax(0,1fr)_minmax(6rem,auto)_minmax(0,1fr)]'
			}
		},
		defaultVariants: { columns: 1 }
	});

	/** Label/value pairs for detail pages and side panels */
	type Props = { items: KeyValueItem[]; columns?: VariantProps<typeof variants>['columns'] };

	let { items, columns }: Props = $props();
</script>

<div class="@container">
	<dl class={variants({ columns })} data-slot="key-value-list">
		{#each items as item (item.label)}
			<dt class="text-muted-foreground">{item.label}</dt>
			<dd class="min-w-0">
				{#if item.snippet}
					{@render item.snippet()}
				{:else if Array.isArray(item.value)}
					<ul class="list-disc pl-4">
						{#each item.value as entry (entry)}<li>{entry}</li>{/each}
					</ul>
				{:else if item.value == null || item.value === ''}
					<span class="text-muted-foreground">—</span>
				{:else if item.type === 'mono'}
					<Mono value={String(item.value)} copy={item.copy} truncate />
				{:else if item.type === 'datetime' || item.value instanceof Date}
					<RelativeTime value={item.value} />
				{:else if item.type === 'status'}
					<StatusBadge status={String(item.value)} />
				{:else}
					{item.value}
				{/if}
			</dd>
		{/each}
	</dl>
</div>
