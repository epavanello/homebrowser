<script lang="ts">
	import House from '@lucide/svelte/icons/house';
	import { brand } from '#lib/brand.ts';

	/** Wordmark: a house with a cursor feel, the product name next to it */
	let { label = brand.name }: { label?: string } = $props();
</script>

<span class="inline-flex items-center gap-2 font-semibold tracking-tight" data-slot="logo">
	<span
		class="flex size-7 items-center justify-center rounded-md bg-primary text-primary-foreground"
	>
		<House class="size-4" />
	</span>
	{#if label}<span>{label}</span>{/if}
</span>
