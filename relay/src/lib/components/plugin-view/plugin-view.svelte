<script lang="ts" module>
	import { tv } from 'tailwind-variants';

	export const pluginViewVariants = tv({
		slots: {
			root: 'flex flex-col gap-3 p-3 text-foreground',
			heading: 'flex min-w-0 items-center justify-between gap-3 px-0.5',
			name: 'truncate text-sm font-semibold tracking-tight text-foreground',
			version:
				'shrink-0 rounded-full bg-muted px-2 py-0.5 font-mono text-[11px] text-muted-foreground ring-1 ring-border/60',
			notice: 'rounded-xl border border-dashed p-4 text-sm text-muted-foreground'
		}
	});
</script>

<script lang="ts">
	import type { ViewPayload } from '#lib/plugin-view/spec.ts';
	import ViewBlock from './view-block.svelte';

	/**
	 * A plugin's result drawn with its view, or a short notice: no view declared, the run failed,
	 * it waits for an approval. Used by the chat panel (MCP App) and the relay site.
	 */
	type Props = { payload: ViewPayload | null; openLink: (url: string) => void };

	let { payload, openLink }: Props = $props();

	const styles = pluginViewVariants();
</script>

<div class={styles.root()} data-slot="plugin-view">
	{#if !payload}
		<p class={styles.notice()}>Waiting for the plugin's result…</p>
	{:else}
		<div class={styles.heading()}>
			<span class={styles.name()}>{payload.plugin.title}</span>
			<span class={styles.version()}>
				{#if payload.byAgent}
					Prepared by the agent{payload.plugin.name ? ` · from ${payload.plugin.name}` : ''}
				{:else}
					{payload.plugin.name} · {payload.plugin.version}
				{/if}
			</span>
		</div>
		{#if payload.status !== 'completed'}
			<p class={styles.notice()}>{payload.message ?? 'The plugin did not complete.'}</p>
		{:else if !payload.view}
			<p class={styles.notice()}>This plugin has no view: its result is in the conversation.</p>
		{:else}
			<ViewBlock block={payload.view} data={payload.data} images={payload.images} {openLink} />
		{/if}
	{/if}
</div>
