<script lang="ts" module>
	import { tv, type VariantProps } from 'tailwind-variants';

	export const codeVersionVariants = tv({
		slots: {
			root: 'inline-flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-xs text-muted-foreground',
			version: 'mono text-foreground',
			comparison: ''
		},
		variants: {
			/** How a daemon's code compares with the relay's; `behind` is the one to act on */
			status: {
				current: { comparison: 'text-success' },
				behind: { comparison: 'font-medium text-warning' },
				ahead: { comparison: '' },
				different: { comparison: '' },
				unknown: { comparison: '' }
			}
		},
		defaultVariants: { status: 'unknown' }
	});

	export type CodeVersionStatus = NonNullable<VariantProps<typeof codeVersionVariants>['status']>;
</script>

<script lang="ts">
	/**
	 * Which code a side runs: `Daemon 9e58494 (2026-11-22 17:30 UTC) · up to date`. Owner pages
	 * only (machines), never public ones.
	 */
	type Props = {
		label?: string;
		/** `9e58494 (2026-11-22 17:30 UTC)` or `unknown` */
		version: string;
		comparison?: { status: CodeVersionStatus; text: string } | null;
	};

	let { label, version, comparison }: Props = $props();

	const styles = $derived(codeVersionVariants({ status: comparison?.status }));
</script>

<span class={styles.root()} data-slot="code-version">
	{#if label}<span>{label}</span>{/if}
	<span class={styles.version()}>{version}</span>
	{#if comparison && comparison.text !== version}
		<span aria-hidden="true">·</span>
		<span class={styles.comparison()}>{comparison.text}</span>
	{/if}
</span>
