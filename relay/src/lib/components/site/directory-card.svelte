<script lang="ts" module>
	import { tv } from 'tailwind-variants';

	export const directoryCardVariants = tv({
		base: [
			'group/card relative isolate flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card shadow-xs',
			'transition-[box-shadow,border-color,translate] duration-300 ease-out',
			'hover:-translate-y-0.5 hover:border-foreground/15 hover:shadow-lg hover:shadow-foreground/5',
			// a glow of the plugin's color behind the text
			'before:pointer-events-none before:absolute before:inset-0 before:-z-10',
			'before:bg-[radial-gradient(120%_45%_at_0%_100%,color-mix(in_oklab,var(--glow)_10%,transparent),transparent_70%)]'
		]
	});
</script>

<script lang="ts">
	import PluginCard from '#lib/components/app/plugin-card.svelte';
	import { tileColors } from '#lib/components/app/plugin-tile.svelte';
	import PluginThumb from './plugin-thumb.svelte';
	import type { DirectoryPlugin } from './types.ts';

	/**
	 * A plugin in the public directory: its example as a small picture of the chat, then the
	 * plugin's card, whose link covers both.
	 */
	type Props = { plugin: DirectoryPlugin; href: string; category: string };

	let { plugin, href, category }: Props = $props();

	const glow = $derived(tileColors(plugin.name, plugin.accent).from);
</script>

<article class={directoryCardVariants()} style:--glow={glow} data-slot="directory-card">
	{#if plugin.preview}<PluginThumb
			name={plugin.name}
			title={plugin.title}
			preview={plugin.preview}
		/>{/if}
	<PluginCard
		look="site"
		name={plugin.name}
		title={plugin.title}
		hosts={plugin.hosts}
		accent={plugin.accent}
		author={plugin.author.name}
		{category}
		hasView={plugin.hasView}
		{href}
	/>
</article>
