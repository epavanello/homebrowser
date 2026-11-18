<script lang="ts" module>
	import { tv } from 'tailwind-variants';

	export const pluginCardVariants = tv({
		slots: {
			root: [
				'group/plugin relative flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-4 text-card-foreground shadow-xs outline-none',
				'transition-[box-shadow,border-color,translate] duration-300 ease-out',
				'hover:-translate-y-0.5 hover:border-foreground/15 hover:shadow-lg hover:shadow-foreground/5',
				'focus-visible:ring-3 focus-visible:ring-ring/50'
			],
			top: 'flex min-w-0 items-start gap-3',
			names: 'flex min-w-0 flex-1 flex-col gap-0.5',
			title:
				'truncate text-sm font-semibold tracking-tight transition-colors group-hover/plugin:text-primary',
			id: 'mono truncate text-xs text-muted-foreground',
			summary: 'line-clamp-2 text-sm text-pretty text-muted-foreground',
			footer:
				'mt-auto flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-t pt-3 text-xs text-muted-foreground',
			meta: 'inline-flex min-w-0 items-center gap-1',
			metaIcon: 'size-3.5 shrink-0 opacity-70',
			source: 'font-medium text-foreground/80'
		}
	});
</script>

<script lang="ts">
	import Globe from '@lucide/svelte/icons/globe';
	import LayoutTemplate from '@lucide/svelte/icons/layout-template';
	import Play from '@lucide/svelte/icons/play';
	import PluginTile from './plugin-tile.svelte';
	import StatusBadge from './status-badge.svelte';
	import { humanize } from './status.ts';

	/**
	 * One plugin in a grid: tile, name, what it does, where it comes from. Presentational only, so
	 * the app list and the public directory share it.
	 */
	type Props = {
		name: string;
		title: string;
		hosts: string[];
		href: string;
		accent?: string | null;
		/** `community`, `fork` or `own`; with `author` for community plugins */
		source?: 'community' | 'fork' | 'own';
		author?: string | null;
		/** Shown as a badge unless `active` (the usual case says nothing) */
		state?: string;
		hasView?: boolean;
		runCount?: number;
	};

	let { name, title, hosts, href, accent, source, author, state, hasView, runCount }: Props =
		$props();

	const styles = pluginCardVariants();
	const sourceLabel = $derived(
		source === 'community'
			? `Community${author ? ` · ${author}` : ''}`
			: source === 'fork'
				? 'Your fork'
				: source === 'own'
					? 'Yours'
					: null
	);
</script>

<a class={styles.root()} {href} data-slot="plugin-card">
	<div class={styles.top()}>
		<PluginTile {name} {accent} />
		<div class={styles.names()}>
			<span class={styles.title()}>{humanize(name)}</span>
			<span class={styles.id()}>{name}</span>
		</div>
		{#if state && state !== 'active'}<StatusBadge status={state} />{/if}
	</div>
	<p class={styles.summary()}>{title}</p>
	<div class={styles.footer()}>
		{#if sourceLabel}<span class={styles.source()}>{sourceLabel}</span>{/if}
		<span class={styles.meta()}>
			<Globe class={styles.metaIcon()} aria-hidden="true" />
			<span class="truncate">{hosts[0]}{hosts.length > 1 ? ` +${hosts.length - 1}` : ''}</span>
		</span>
		{#if hasView}
			<span class={styles.meta()} title="Shows its results as cards">
				<LayoutTemplate class={styles.metaIcon()} aria-hidden="true" />Cards
			</span>
		{/if}
		{#if runCount}
			<span class={styles.meta()}>
				<Play class={styles.metaIcon()} aria-hidden="true" />{runCount}
				{runCount === 1 ? 'run' : 'runs'}
			</span>
		{/if}
	</div>
</a>
