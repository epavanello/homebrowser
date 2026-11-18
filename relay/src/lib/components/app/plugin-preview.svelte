<script lang="ts" module>
	import { tv } from 'tailwind-variants';

	export const pluginPreviewVariants = tv({
		slots: {
			root: 'flex min-w-0 flex-col overflow-hidden rounded-2xl border bg-muted/40 shadow-sm',
			bar: 'flex items-center gap-3 border-b bg-card/80 px-4 py-2.5 backdrop-blur',
			dots: 'flex gap-1.5 [&>span]:size-2.5 [&>span]:rounded-full [&>span]:bg-foreground/15',
			label: 'min-w-0 flex-1 truncate text-xs font-medium text-muted-foreground',
			kind: 'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ring-1',
			stage: [
				'relative max-h-[46rem] overflow-y-auto p-3 sm:p-6',
				// a quiet dotted backdrop, so the panel reads as a panel
				'bg-[radial-gradient(var(--color-border)_1px,transparent_1px)] [background-size:16px_16px]'
			],
			panel: 'mx-auto max-w-xl rounded-xl border bg-background shadow-lg shadow-foreground/5',
			caption: 'border-t bg-card/60 px-4 py-2 text-xs text-muted-foreground',
			/** The owner's message that led to the run, as in a conversation */
			ask: 'mx-auto mb-3 flex max-w-xl justify-end',
			bubble:
				'max-w-[85%] rounded-2xl rounded-br-sm bg-primary px-3.5 py-2 text-sm text-pretty text-primary-foreground shadow-sm',
			ran: 'mx-auto mb-2 flex max-w-xl items-center gap-1.5 px-1 text-xs text-muted-foreground'
		},
		variants: {
			/** `compact` caps the stage's height (the landing); the rest scrolls inside */
			size: { default: {}, compact: { stage: 'max-h-[36rem]' } },
			sample: {
				true: { kind: 'bg-muted text-muted-foreground ring-border' },
				false: { kind: 'bg-primary/10 text-primary ring-primary/20' }
			}
		}
	});
</script>

<script lang="ts">
	import Plug from '@lucide/svelte/icons/plug';
	import Sparkles from '@lucide/svelte/icons/sparkles';
	import PluginView from '#lib/components/plugin-view/plugin-view.svelte';
	import type { Block, ViewPayload } from '#lib/plugin-view/spec.ts';

	/**
	 * How a plugin's result looks in the chat, drawn with invented example data (or placeholders
	 * from the output schema): the same component as the chat panel, in a frame.
	 */
	type Props = {
		name: string;
		title: string;
		versionLabel: string;
		view: Block;
		data: unknown;
		images: Record<string, string>;
		/** Placeholder data generated from the schema, not a real example */
		sample?: boolean;
		/** What the owner asked: drawn as their message above the result */
		prompt?: string;
		size?: 'default' | 'compact';
	};

	let {
		name,
		title,
		versionLabel,
		view,
		data,
		images,
		sample = false,
		prompt,
		size
	}: Props = $props();

	const styles = $derived(pluginPreviewVariants({ sample, size }));
	const payload = $derived<ViewPayload>({
		plugin: { name, version: versionLabel, title },
		status: 'completed',
		view,
		data,
		images
	});
	const openLink = (url: string) => window.open(url, '_blank', 'noopener,noreferrer');
</script>

<figure class={styles.root()} data-slot="plugin-preview">
	<div class={styles.bar()}>
		<div class={styles.dots()} aria-hidden="true"><span></span><span></span><span></span></div>
		<span class={styles.label()}>In the chat: plugin_show {name}</span>
		<span class={styles.kind()}>
			<Sparkles class="size-3" aria-hidden="true" />{sample ? 'Placeholder data' : 'Example data'}
		</span>
	</div>
	<div class={styles.stage()}>
		{#if prompt}
			<div class={styles.ask()}><p class={styles.bubble()}>{prompt}</p></div>
			<p class={styles.ran()}>
				<Plug class="size-3.5" aria-hidden="true" />Your agent ran
				<span class="mono text-foreground/80">{name}</span>
			</p>
		{/if}
		<div class={styles.panel()}><PluginView {payload} {openLink} /></div>
	</div>
	<figcaption class={styles.caption()}>
		{sample
			? 'No example yet: placeholder values generated from the output schema show the layout.'
			: 'Invented sample data. Your runs show your own results, the same way.'}
	</figcaption>
</figure>
