<script lang="ts" module>
	import { tv, type VariantProps } from 'tailwind-variants';

	export const emptyStateVariants = tv({
		slots: {
			root: 'flex flex-col items-center justify-center gap-3 text-center',
			icon: 'flex size-9 items-center justify-center rounded-md bg-muted text-muted-foreground',
			title: 'text-sm font-medium text-balance',
			description: 'text-sm text-pretty text-muted-foreground'
		},
		variants: {
			/** `page` fills a section, `inline` sits inside a table or panel */
			variant: {
				page: { root: 'min-h-[40vh] p-8' },
				inline: { root: 'p-6' }
			}
		},
		defaultVariants: { variant: 'inline' }
	});

	export type EmptyStateVariant = VariantProps<typeof emptyStateVariants>['variant'];
</script>

<script lang="ts">
	import type { Component, Snippet } from 'svelte';

	type Props = {
		title: string;
		description?: string;
		icon?: Component;
		variant?: EmptyStateVariant;
		/** Call to action, usually one Button */
		action?: Snippet;
	};

	let { title, description, icon: Icon, variant, action }: Props = $props();

	const styles = $derived(emptyStateVariants({ variant }));
</script>

<div class={styles.root()} data-slot="empty-state">
	{#if Icon}
		<span class={styles.icon()}><Icon class="size-4" /></span>
	{/if}
	<div class="flex max-w-sm flex-col gap-1">
		<p class={styles.title()}>{title}</p>
		{#if description}<p class={styles.description()}>{description}</p>{/if}
	</div>
	{#if action}{@render action()}{/if}
</div>
