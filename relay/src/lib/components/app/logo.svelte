<script lang="ts">
	import House from '@lucide/svelte/icons/house';
	import { brand } from '#lib/brand.ts';

	/** Wordmark: a house with a cursor feel, the product name next to it */
	/** `responsive`: the name shows from `sm` up, the mark alone on phones (app bar) */
	let { label = brand.name, responsive = false }: { label?: string; responsive?: boolean } =
		$props();
</script>

<span class="inline-flex items-center gap-2 font-semibold tracking-tight" data-slot="logo">
	<span
		class="flex size-7 items-center justify-center rounded-md bg-primary text-primary-foreground"
	>
		<House class="size-4" />
	</span>
	{#if label}<span class={responsive ? 'hidden sm:inline' : ''}>{label}</span>{/if}
</span>
