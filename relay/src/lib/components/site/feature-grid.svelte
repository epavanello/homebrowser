<script lang="ts" module>
	import { tv, type VariantProps } from 'tailwind-variants';

	export const featureGridVariants = tv({
		base: 'grid gap-px overflow-hidden rounded-lg border bg-border shadow-plate sm:grid-cols-2',
		variants: { columns: { 2: '', 3: 'lg:grid-cols-3', 4: 'lg:grid-cols-4' } },
		defaultVariants: { columns: 3 }
	});
</script>

<script lang="ts">
	import type { Feature } from './types.ts';

	/** Icon, title and one paragraph per item, in a grid of plates */
	type Props = { items: Feature[]; columns?: VariantProps<typeof featureGridVariants>['columns'] };

	let { items, columns }: Props = $props();
</script>

<ul class={featureGridVariants({ columns })} data-slot="feature-grid">
	{#each items as item (item.title)}
		<li class="flex flex-col gap-2 bg-card p-5 sm:p-6">
			<span
				class="flex size-8 items-center justify-center rounded-md border bg-primary/10 text-primary"
			>
				<item.icon class="size-4" aria-hidden="true" />
			</span>
			<h3 class="font-semibold">{item.title}</h3>
			<p class="text-sm text-pretty text-muted-foreground">{item.description}</p>
		</li>
	{/each}
</ul>
