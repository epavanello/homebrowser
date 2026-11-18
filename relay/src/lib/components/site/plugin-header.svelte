<script lang="ts">
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import type { Snippet } from 'svelte';
	import PluginHero from '#lib/components/app/plugin-hero.svelte';

	/**
	 * The first screen of a plugin's public page, on the dot-grid floor: a link back to the
	 * directory, the plugin's tile, name and one line, short facts, then the actions.
	 */
	type Props = {
		name: string;
		title: string;
		accent?: string | null;
		facts?: string[];
		back: { href: string; label: string };
		actions?: Snippet;
	};

	let { name, title, accent, facts, back, actions }: Props = $props();
</script>

<section class="border-b bg-forge-grid" data-slot="plugin-header">
	<div class="mx-auto flex max-w-5xl flex-col gap-6 px-4 py-10 sm:px-6 lg:py-14">
		<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved by the page -->
		<a
			href={back.href}
			class="inline-flex w-fit items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
		>
			<ArrowLeft class="size-4" aria-hidden="true" />{back.label}
		</a>
		<PluginHero {name} {title} {accent} {facts} size="site" />
		{#if actions}<div class="flex flex-wrap gap-2">{@render actions()}</div>{/if}
	</div>
</section>
