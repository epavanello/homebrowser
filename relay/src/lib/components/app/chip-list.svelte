<script lang="ts" module>
	import { tv } from 'tailwind-variants';

	export const chipListVariants = tv({
		slots: {
			root: 'flex min-w-0 flex-wrap items-center gap-1.5',
			label: 'text-xs text-muted-foreground',
			chip: 'mono rounded-md border bg-muted/50 px-2 py-0.5 text-xs'
		}
	});
</script>

<script lang="ts">
	/** Short values as small monospace chips (hosts, tags) */
	type Props = { items: string[]; label?: string };

	let { items, label }: Props = $props();

	const styles = chipListVariants();
</script>

{#if items.length}
	<ul class={styles.root()} aria-label={label} data-slot="chip-list">
		{#if label}<li class={styles.label()} aria-hidden="true">{label}</li>{/if}
		{#each items as item (item)}<li class={styles.chip()}>{item}</li>{/each}
	</ul>
{/if}
