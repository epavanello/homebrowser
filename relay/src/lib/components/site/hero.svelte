<script lang="ts">
	import type { Snippet } from 'svelte';
	import { Badge } from '#lib/components/ui/badge/index.js';

	/**
	 * The landing's first screen on the dot-grid floor: eyebrow, headline, one paragraph,
	 * actions, a small note under them; an illustration beside it from `lg` up (below on phones).
	 */
	type Props = {
		eyebrow?: string;
		title: string;
		description: string;
		actions?: Snippet;
		note?: string;
		aside?: Snippet;
	};

	let { eyebrow, title, description, actions, note, aside }: Props = $props();
</script>

<section class="border-b bg-forge-grid" data-slot="hero">
	<div
		class="mx-auto grid max-w-5xl items-center gap-10 px-4 py-14 sm:px-6 lg:grid-cols-[1.1fr_1fr] lg:py-20"
	>
		<div class="flex flex-col gap-5">
			{#if eyebrow}<Badge variant="outline" class="bg-background">{eyebrow}</Badge>{/if}
			<h1
				class="font-display text-4xl leading-[1.05] font-semibold tracking-tight text-balance sm:text-5xl"
			>
				{title}
			</h1>
			<p class="max-w-xl text-lg text-pretty text-muted-foreground">{description}</p>
			{#if actions}<div class="flex flex-wrap gap-2">{@render actions()}</div>{/if}
			{#if note}<p class="text-sm text-muted-foreground">{note}</p>{/if}
		</div>
		{#if aside}<div class="min-w-0">{@render aside()}</div>{/if}
	</div>
</section>
