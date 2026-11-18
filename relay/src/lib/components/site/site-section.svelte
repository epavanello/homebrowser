<script lang="ts" module>
	import { tv, type VariantProps } from 'tailwind-variants';

	export const siteSectionVariants = tv({
		slots: {
			root: 'scroll-mt-14 border-b',
			inner: 'mx-auto flex max-w-5xl flex-col gap-8 px-4 py-14 sm:px-6 lg:py-16',
			header: 'flex max-w-2xl flex-col gap-2',
			eyebrow: 'text-sm font-medium text-primary',
			title: 'font-display text-2xl font-semibold tracking-tight text-balance sm:text-3xl',
			description: 'text-pretty text-muted-foreground sm:text-lg'
		},
		variants: {
			/** `muted` alternates the background between sections */
			tone: { default: {}, muted: { root: 'bg-muted/40' } }
		},
		defaultVariants: { tone: 'default' }
	});

	export type SiteSectionTone = VariantProps<typeof siteSectionVariants>['tone'];
</script>

<script lang="ts">
	import type { Snippet } from 'svelte';

	/** A band of the landing: heading block, then content */
	type Props = {
		id?: string;
		eyebrow?: string;
		/** Without a title the band has no heading block (the page's own header says it) */
		title?: string;
		description?: string;
		tone?: SiteSectionTone;
		children: Snippet;
	};

	let { id, eyebrow, title, description, tone, children }: Props = $props();

	const styles = $derived(siteSectionVariants({ tone }));
	const headingId = $props.id();
</script>

<section
	{id}
	class={styles.root()}
	aria-labelledby={title ? headingId : undefined}
	data-slot="site-section"
>
	<div class={styles.inner()}>
		{#if title}
			<header class={styles.header()}>
				{#if eyebrow}<p class={styles.eyebrow()}>{eyebrow}</p>{/if}
				<h2 id={headingId} class={styles.title()}>{title}</h2>
				{#if description}<p class={styles.description()}>{description}</p>{/if}
			</header>
		{/if}
		{@render children()}
	</div>
</section>
