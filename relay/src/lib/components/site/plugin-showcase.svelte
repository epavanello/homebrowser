<script lang="ts" module>
	import { tv } from 'tailwind-variants';

	export const pluginShowcaseVariants = tv({
		slots: {
			root: 'grid min-w-0 gap-6 lg:grid-cols-[17rem_minmax(0,1fr)] lg:gap-8',
			side: 'flex min-w-0 flex-col gap-5',
			tabs: [
				'-mx-4 flex snap-x scroll-px-4 gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:scroll-px-0 sm:px-0',
				'lg:flex-col lg:overflow-visible lg:pb-0'
			],
			tab: [
				'group/tab flex w-64 shrink-0 snap-start items-center gap-3 rounded-xl border p-3 text-left outline-none lg:w-auto',
				'transition-[background-color,border-color,box-shadow] duration-200',
				'focus-visible:ring-3 focus-visible:ring-ring/50'
			],
			tabText: 'flex min-w-0 flex-col gap-0.5',
			tabName: 'truncate text-sm font-semibold tracking-tight',
			tabTitle: 'line-clamp-2 text-xs text-pretty text-muted-foreground',
			more: 'hidden flex-col gap-2 lg:flex',
			moreLabel: 'text-xs font-medium tracking-wide text-muted-foreground uppercase',
			link: 'inline-flex w-fit items-center gap-1 text-sm font-medium text-primary hover:underline',
			panel: 'flex min-w-0 flex-col gap-4 outline-none'
		},
		variants: {
			selected: {
				true: { tab: 'border-primary/40 bg-card shadow-md shadow-foreground/5' },
				false: { tab: 'border-transparent bg-transparent hover:border-border hover:bg-card/60' }
			}
		}
	});
</script>

<script lang="ts">
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import PluginPreview from '#lib/components/app/plugin-preview.svelte';
	import PluginTile from '#lib/components/app/plugin-tile.svelte';
	import PromptList from '#lib/components/app/prompt-list.svelte';
	import { humanize } from '#lib/components/app/status.ts';
	import type { DirectoryPlugin } from './types.ts';

	/**
	 * A few community plugins as tabs, each drawn as in the chat: what the owner asked, then the
	 * cards of the result (example data). Other prompts and a link to the plugin's page follow.
	 */
	type Props = {
		plugins: DirectoryPlugin[];
		/** The plugin's public page */
		hrefOf: (name: string) => string;
	};

	let { plugins, hrefOf }: Props = $props();

	let selectedName = $state<string | null>(null);
	const selected = $derived(plugins.find((p) => p.name === selectedName) ?? plugins[0]);
	const id = $props.id();
	const tabs: HTMLButtonElement[] = $state([]);

	function onkeydown(event: KeyboardEvent, index: number) {
		const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
		if (!step) return;
		event.preventDefault();
		const next = (index + step + plugins.length) % plugins.length;
		selectedName = plugins[next]!.name;
		tabs[next]?.focus();
	}
</script>

{#if selected}
	{@const styles = pluginShowcaseVariants()}
	<div class={styles.root()} data-slot="plugin-showcase">
		<div class={styles.side()}>
			<div class={styles.tabs()} role="tablist" aria-label="Community plugins">
				{#each plugins as plugin, index (plugin.name)}
					{@const active = plugin.name === selected.name}
					<button
						bind:this={tabs[index]}
						type="button"
						role="tab"
						id="{id}-tab-{index}"
						aria-selected={active}
						aria-controls="{id}-panel"
						tabindex={active ? 0 : -1}
						class={pluginShowcaseVariants({ selected: active }).tab()}
						onclick={() => (selectedName = plugin.name)}
						onkeydown={(event) => onkeydown(event, index)}
					>
						<PluginTile name={plugin.name} accent={plugin.accent} />
						<span class={styles.tabText()}>
							<span class={styles.tabName()}>{humanize(plugin.name)}</span>
							<span class={styles.tabTitle()}>{plugin.title}</span>
						</span>
					</button>
				{/each}
			</div>
			{#if selected.prompts.length > 1}
				<div class={styles.more()}>
					<p class={styles.moreLabel()}>Also ask</p>
					<PromptList prompts={selected.prompts.slice(1)} label="More prompts" />
				</div>
			{/if}
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved by the page -->
			<a class={styles.link({ class: 'hidden lg:inline-flex' })} href={hrefOf(selected.name)}>
				See {humanize(selected.name)} in the directory<ArrowRight
					class="size-4"
					aria-hidden="true"
				/>
			</a>
		</div>

		<div
			class={styles.panel()}
			role="tabpanel"
			id="{id}-panel"
			aria-labelledby="{id}-tab-{plugins.indexOf(selected)}"
		>
			{#if selected.preview}
				<PluginPreview
					name={selected.name}
					title={selected.title}
					versionLabel="community"
					view={selected.preview.view}
					data={selected.preview.data}
					images={selected.preview.images}
					prompt={selected.prompts[0]}
					size="compact"
				/>
			{/if}
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolved by the page -->
			<a class={styles.link({ class: 'lg:hidden' })} href={hrefOf(selected.name)}>
				See {humanize(selected.name)} in the directory<ArrowRight
					class="size-4"
					aria-hidden="true"
				/>
			</a>
		</div>
	</div>
{/if}
