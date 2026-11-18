<script lang="ts" module>
	import { tv, type VariantProps } from 'tailwind-variants';

	export const ctaPanelVariants = tv({
		slots: {
			root: [
				'relative isolate grid min-w-0 gap-6 overflow-hidden rounded-2xl border p-6 shadow-plate sm:p-8',
				'md:grid-cols-[minmax(0,1fr)_auto] md:items-center md:gap-10'
			],
			text: 'flex min-w-0 flex-col gap-3',
			title: 'font-display text-2xl font-semibold tracking-tight text-balance sm:text-3xl',
			description: 'max-w-xl text-pretty text-muted-foreground',
			steps: 'flex flex-col gap-2 pt-1 sm:flex-row sm:flex-wrap sm:gap-x-5',
			step: 'flex items-center gap-2 text-sm font-medium',
			number:
				'grid size-6 shrink-0 place-items-center rounded-full bg-primary/10 text-xs font-semibold text-primary ring-1 ring-primary/20',
			actions: 'flex flex-wrap gap-2 md:flex-col md:items-stretch'
		},
		variants: {
			/** `accent`: a wash of the primary color, for the page's main call to action */
			tone: {
				default: { root: 'bg-card' },
				accent: {
					root: [
						'bg-card',
						'before:absolute before:inset-0 before:-z-10 before:bg-[radial-gradient(90%_120%_at_100%_0%,color-mix(in_oklab,var(--primary)_14%,transparent),transparent_65%)]'
					]
				}
			}
		},
		defaultVariants: { tone: 'default' }
	});

	export type CtaPanelTone = VariantProps<typeof ctaPanelVariants>['tone'];
</script>

<script lang="ts">
	import type { Snippet } from 'svelte';

	/** A call to action: a title, one paragraph, optional numbered steps, then the buttons */
	type Props = {
		title: string;
		description: string;
		steps?: string[];
		tone?: CtaPanelTone;
		actions: Snippet;
		/** Heading level: `h2` on its own band, `h3` inside a section */
		level?: 'h2' | 'h3';
	};

	let { title, description, steps = [], tone, actions, level = 'h2' }: Props = $props();

	const styles = $derived(ctaPanelVariants({ tone }));
</script>

<div class={styles.root()} data-slot="cta-panel">
	<div class={styles.text()}>
		<svelte:element this={level} class={styles.title()}>{title}</svelte:element>
		<p class={styles.description()}>{description}</p>
		{#if steps.length}
			<ol class={styles.steps()}>
				{#each steps as step, index (step)}
					<li class={styles.step()}>
						<span class={styles.number()} aria-hidden="true">{index + 1}</span>{step}
					</li>
				{/each}
			</ol>
		{/if}
	</div>
	<div class={styles.actions()}>{@render actions()}</div>
</div>
