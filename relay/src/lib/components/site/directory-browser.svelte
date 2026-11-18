<script lang="ts" module>
	import { tv } from 'tailwind-variants';

	export const directoryBrowserVariants = tv({
		slots: {
			root: 'flex min-w-0 flex-col gap-5',
			toolbar: 'flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between',
			search: 'relative block w-full sm:max-w-xs',
			searchIcon:
				'pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground',
			filters: '-mx-4 flex gap-1.5 overflow-x-auto px-4 sm:mx-0 sm:flex-wrap sm:px-0',
			filter: [
				'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-sm outline-none',
				'transition-colors focus-visible:ring-3 focus-visible:ring-ring/50'
			],
			count: 'text-xs tabular-nums opacity-70',
			grid: 'grid gap-3 sm:grid-cols-2 lg:grid-cols-3',
			status: 'text-sm text-muted-foreground',
			/** The last cell: an invitation to publish */
			yours: [
				'group/yours flex min-h-40 flex-col items-start justify-center gap-2 rounded-xl border border-dashed p-5 outline-none sm:min-h-80',
				'transition-colors hover:border-primary/40 hover:bg-primary/5 focus-visible:ring-3 focus-visible:ring-ring/50'
			],
			yoursIcon:
				'grid size-11 place-items-center rounded-xl border border-dashed text-muted-foreground transition-colors group-hover/yours:border-primary/40 group-hover/yours:text-primary',
			yoursTitle: 'text-sm font-semibold',
			yoursText: 'text-sm text-pretty text-muted-foreground',
			empty: 'rounded-xl border border-dashed px-6 py-10 text-center text-sm text-muted-foreground'
		},
		variants: {
			active: {
				true: { filter: 'border-foreground bg-foreground text-background' },
				false: {
					filter: 'bg-card text-muted-foreground hover:border-foreground/30 hover:text-foreground'
				}
			}
		}
	});
</script>

<script lang="ts">
	import Plus from '@lucide/svelte/icons/plus';
	import Search from '@lucide/svelte/icons/search';
	import DirectoryCard from './directory-card.svelte';
	import { Input } from '#lib/components/ui/input/index.js';
	import type { DirectoryPlugin } from './types.ts';

	/**
	 * Every community plugin as cards, with a search (site, task, author, tag) and category
	 * filters; filtering happens in the browser. The last cell invites to publish one.
	 */
	type Props = {
		plugins: DirectoryPlugin[];
		/** Readable name of each category */
		categories: Record<string, string>;
		hrefOf: (name: string) => string;
		/** Where "Publish your plugin" leads (the guide) */
		publishHref: string;
	};

	let { plugins, categories, hrefOf, publishHref }: Props = $props();

	let query = $state('');
	let category = $state<string | null>(null);

	const styles = directoryBrowserVariants();
	const labelOf = (key: string) => categories[key] ?? key;

	/** Categories that have plugins, most plugins first */
	const present = $derived(
		Object.entries(Object.groupBy(plugins, (plugin) => plugin.category))
			.map(([key, list]) => ({ key, count: list?.length ?? 0 }))
			.toSorted((a, b) => b.count - a.count || labelOf(a.key).localeCompare(labelOf(b.key)))
	);

	const matches = (plugin: DirectoryPlugin) => {
		const words = query.toLowerCase().split(/\s+/).filter(Boolean);
		const haystack = [
			plugin.name,
			plugin.title,
			plugin.description,
			plugin.author.name,
			plugin.author.github ?? '',
			labelOf(plugin.category),
			...plugin.tags,
			...plugin.hosts
		]
			.join(' ')
			.toLowerCase();
		return words.every((word) => haystack.includes(word));
	};

	const shown = $derived(
		plugins.filter((plugin) => (!category || plugin.category === category) && matches(plugin))
	);
</script>

{#snippet filter(key: string | null, label: string, count: number)}
	<button
		type="button"
		class={directoryBrowserVariants({ active: category === key }).filter()}
		aria-pressed={category === key}
		onclick={() => (category = key)}
	>
		{label}<span class={styles.count()}>{count}</span>
	</button>
{/snippet}

<div class={styles.root()} data-slot="directory-browser">
	<div class={styles.toolbar()}>
		<div class={styles.filters()} role="group" aria-label="Categories">
			{@render filter(null, 'All', plugins.length)}
			{#each present as item (item.key)}
				{@render filter(item.key, labelOf(item.key), item.count)}
			{/each}
		</div>
		<label class={styles.search()}>
			<span class="sr-only">Search plugins</span>
			<Search class={styles.searchIcon()} aria-hidden="true" />
			<Input
				type="search"
				bind:value={query}
				placeholder="Search by site, task or author"
				class="bg-card pl-8"
			/>
		</label>
	</div>

	<p class="sr-only" aria-live="polite">
		{shown.length}
		{shown.length === 1 ? 'plugin' : 'plugins'}
	</p>

	{#if shown.length}
		<ul class={styles.grid()} aria-label="Plugins">
			{#each shown as plugin (plugin.name)}
				<li class="flex min-w-0 [&>*]:flex-1">
					<DirectoryCard {plugin} href={hrefOf(plugin.name)} category={labelOf(plugin.category)} />
				</li>
			{/each}
			<li class="flex min-w-0 [&>*]:flex-1">
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- external guide -->
				<a class={styles.yours()} href={publishHref}>
					<span class={styles.yoursIcon()}><Plus class="size-5" aria-hidden="true" /></span>
					<span class={styles.yoursTitle()}>Your plugin here</span>
					<span class={styles.yoursText()}>
						Turn a task your agent repeats into a plugin every relay can use.
					</span>
				</a>
			</li>
		</ul>
	{:else}
		<div class={styles.empty()}>
			<p class="font-medium text-foreground">No plugin matches yet.</p>
			<p>
				Try another word, or
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- external guide -->
				<a class="font-medium text-primary hover:underline" href={publishHref}
					>publish the one you need</a
				>.
			</p>
		</div>
	{/if}
</div>
