<script lang="ts">
	import PluginView from '#lib/components/plugin-view/plugin-view.svelte';
	import type { ViewPayload } from '#lib/plugin-view/spec.ts';
	import type { DirectoryPlugin } from './types.ts';

	/**
	 * A plugin's example as a small picture of the chat panel: the real view, scaled down, inert
	 * (nothing in it can be focused or clicked) and faded at the bottom.
	 */
	type Props = { name: string; title: string; preview: NonNullable<DirectoryPlugin['preview']> };

	let { name, title, preview }: Props = $props();

	const payload = $derived<ViewPayload>({
		plugin: { name, version: 'community', title },
		status: 'completed',
		...preview
	});
</script>

<div
	class="relative h-52 overflow-hidden border-b bg-muted/50 bg-[radial-gradient(var(--color-border)_1px,transparent_1px)] [background-size:14px_14px]"
	aria-hidden="true"
	inert
	data-slot="plugin-thumb"
>
	<div
		class="absolute top-4 left-4 w-[calc((100%-2rem)/0.62)] origin-top-left scale-[0.62] rounded-xl border bg-background shadow-lg shadow-foreground/10 transition-transform duration-500 ease-out group-hover/card:-translate-y-6"
	>
		<PluginView {payload} openLink={() => {}} />
	</div>
	<div
		class="absolute inset-x-0 bottom-0 h-20 bg-linear-to-t from-card via-card/70 to-transparent"
	></div>
</div>
