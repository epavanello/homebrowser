<script lang="ts" module>
	import { tv, type VariantProps } from 'tailwind-variants';

	export const codeBlockVariants = tv({
		slots: {
			root: 'relative min-w-0 rounded-md border bg-muted/40',
			pre: 'mono overflow-x-auto p-3 text-xs leading-relaxed whitespace-pre',
			copy: 'absolute top-1.5 right-1.5',
			/** Server-highlighted Shiki HTML (dual themes as CSS variables, light/dark by `.dark`) */
			html: [
				'mono overflow-x-auto py-3 text-xs leading-relaxed',
				'[&_pre]:m-0 [&_pre]:w-max [&_pre]:min-w-full [&_pre]:bg-transparent! [&_pre]:whitespace-pre',
				'[&_code]:[counter-reset:line] [&_.line]:inline-block [&_.line]:min-h-[1lh] [&_.line]:w-full [&_.line]:px-3',
				'[&_span]:text-(--shiki-light) dark:[&_span]:text-(--shiki-dark)',
				'[&_.line::before]:mr-4 [&_.line::before]:inline-block [&_.line::before]:w-6 [&_.line::before]:text-right [&_.line::before]:text-muted-foreground/60 [&_.line::before]:select-none',
				'[&_.line::before]:[counter-increment:line] [&_.line::before]:content-[counter(line)]'
			]
		},
		variants: {
			/** `tall` caps long code with its own scroll; `auto` grows with the content */
			size: {
				auto: {},
				tall: { pre: 'max-h-[32rem] overflow-y-auto', html: 'max-h-[32rem] overflow-y-auto' }
			}
		},
		defaultVariants: { size: 'tall' }
	});

	export type CodeBlockSize = VariantProps<typeof codeBlockVariants>['size'];
</script>

<script lang="ts">
	import CopyButton from './copy-button.svelte';

	/** Source code or JSON, monospace, scrollable, with a copy button */
	type Props = {
		code: string;
		/** Highlighted HTML of `code` (from the server); `code` is still what gets copied */
		html?: string | null;
		label?: string;
		size?: CodeBlockSize;
	};

	let { code, html, label, size }: Props = $props();

	const styles = $derived(codeBlockVariants({ size }));
</script>

<div class={styles.root()} data-slot="code-block">
	{#if html}
		<div class={styles.html()} role="region" aria-label={label}>
			<!-- eslint-disable-next-line svelte/no-at-html-tags -- Shiki output, escaped by Shiki on the server -->
			{@html html}
		</div>
	{:else}
		<pre class={styles.pre()} aria-label={label}><code>{code}</code></pre>
	{/if}
	<span class={styles.copy()}><CopyButton value={code} /></span>
</div>
