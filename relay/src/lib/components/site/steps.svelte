<script lang="ts">
	import type { Step } from './types.ts';

	/** Numbered steps, side by side from `md` up */
	let { items }: { items: Step[] } = $props();
</script>

<ol class="grid gap-3 md:grid-cols-3" data-slot="steps">
	{#each items as item, index (item.title)}
		<li class="flex flex-col gap-2 rounded-lg border bg-card p-5 shadow-plate">
			<span class="font-display text-3xl leading-none font-semibold text-primary tabular-nums"
				>{index + 1}</span
			>
			<h3 class="font-semibold">{item.title}</h3>
			<p class="text-sm text-pretty text-muted-foreground">{item.description}</p>
		</li>
	{/each}
</ol>
