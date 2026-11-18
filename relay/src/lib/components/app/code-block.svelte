<script lang="ts" module>
	import { tv, type VariantProps } from 'tailwind-variants';

	export const codeBlockVariants = tv({
		slots: {
			root: 'relative min-w-0 rounded-md border bg-muted/40',
			pre: 'mono overflow-x-auto p-3 text-xs leading-relaxed whitespace-pre',
			copy: 'absolute top-1.5 right-1.5'
		},
		variants: {
			/** `tall` caps long code with its own scroll; `auto` grows with the content */
			size: { auto: {}, tall: { pre: 'max-h-[32rem] overflow-y-auto' } }
		},
		defaultVariants: { size: 'tall' }
	});

	export type CodeBlockSize = VariantProps<typeof codeBlockVariants>['size'];
</script>

<script lang="ts">
	import CopyButton from './copy-button.svelte';

	/** Source code or JSON, monospace, scrollable, with a copy button */
	type Props = { code: string; label?: string; size?: CodeBlockSize };

	let { code, label, size }: Props = $props();

	const styles = $derived(codeBlockVariants({ size }));
</script>

<div class={styles.root()} data-slot="code-block">
	<pre class={styles.pre()} aria-label={label}><code>{code}</code></pre>
	<span class={styles.copy()}><CopyButton value={code} /></span>
</div>
