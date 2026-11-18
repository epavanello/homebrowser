<script lang="ts" module>
	import { tv } from 'tailwind-variants';

	export const pluginHeroVariants = tv({
		slots: {
			root: 'flex min-w-0 items-start gap-4 pt-1',
			text: 'flex min-w-0 flex-col gap-1',
			titleRow: 'flex flex-wrap items-center gap-2',
			title: 'text-2xl leading-tight font-semibold tracking-tight text-balance',
			lead: 'max-w-2xl text-base text-pretty text-muted-foreground',
			meta: 'flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground [&>*+*]:before:mr-2 [&>*+*]:before:content-["·"]',
			id: 'mono'
		},
		variants: {
			/** `site`: the public directory's page, with the display face */
			size: {
				app: {},
				site: {
					root: 'gap-5',
					text: 'gap-2',
					title: 'font-display text-3xl sm:text-4xl',
					lead: 'text-lg',
					meta: 'text-sm'
				}
			}
		},
		defaultVariants: { size: 'app' }
	});
</script>

<script lang="ts">
	import type { Snippet } from 'svelte';
	import PluginTile from './plugin-tile.svelte';
	import { humanize } from './status.ts';

	/** The top of a plugin page: tile, a readable name, what it does, where it comes from */
	type Props = {
		name: string;
		title: string;
		accent?: string | null;
		/** Short facts: `community v1`, `by Homebrowser`, `social` */
		facts?: string[];
		/** Next to the name: a status badge */
		badges?: Snippet;
		size?: 'app' | 'site';
	};

	let { name, title, accent, facts = [], badges, size }: Props = $props();

	const styles = $derived(pluginHeroVariants({ size }));
</script>

<div class={styles.root()} data-slot="plugin-hero">
	<PluginTile {name} {accent} size={size === 'site' ? 'xl' : 'lg'} />
	<div class={styles.text()}>
		<div class={styles.titleRow()}>
			<h1 class={styles.title()}>{humanize(name)}</h1>
			{#if badges}{@render badges()}{/if}
		</div>
		<p class={styles.lead()}>{title}</p>
		<div class={styles.meta()}>
			<span class={styles.id()}>{name}</span>
			{#each facts as fact (fact)}<span>{fact}</span>{/each}
		</div>
	</div>
</div>
