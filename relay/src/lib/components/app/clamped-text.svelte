<script lang="ts" module>
	import { tv } from 'tailwind-variants';

	export const clampedTextVariants = tv({
		slots: {
			root: 'flex min-w-0 flex-col items-start gap-1',
			text: 'max-w-prose text-sm leading-relaxed text-pretty whitespace-pre-line',
			toggle:
				'rounded text-xs text-muted-foreground underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/50'
		},
		variants: {
			clamped: { true: { text: 'line-clamp-3' }, false: {} }
		},
		defaultVariants: { clamped: true }
	});
</script>

<script lang="ts">
	/** Long agent-written prose: three lines, then "Show more" */
	type Props = { text: string; threshold?: number };

	let { text, threshold = 200 }: Props = $props();

	let expanded = $state(false);
	const long = $derived(text.length > threshold || text.split('\n').length > 3);
	const styles = $derived(clampedTextVariants({ clamped: long && !expanded }));
</script>

<div class={styles.root()} data-slot="clamped-text">
	<p class={styles.text()}>{text}</p>
	{#if long}
		<button type="button" class={styles.toggle()} onclick={() => (expanded = !expanded)}>
			{expanded ? 'Show less' : 'Show more'}
		</button>
	{/if}
</div>
