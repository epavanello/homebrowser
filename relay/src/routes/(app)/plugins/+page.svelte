<script lang="ts">
	import Search from '@lucide/svelte/icons/search';
	import { resolve } from '$app/paths';
	import { Boundary, Callout, EmptyState, Page, PluginCard } from '#lib/components/app/index.ts';
	import { Input } from '#lib/components/ui/input/index.js';
	import { getPlugins } from '#lib/functions/plugins.remote.ts';

	let query = $state('');

	type Card = Awaited<ReturnType<typeof getPlugins>>['plugins'][number];
	const matches = (plugin: Card) => {
		const words = query.toLowerCase().split(/\s+/).filter(Boolean);
		const haystack = [plugin.name, plugin.title, plugin.description, ...plugin.hosts]
			.join(' ')
			.toLowerCase();
		return words.every((word) => haystack.includes(word));
	};
</script>

{#snippet grid(plugins: Card[])}
	<div class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
		{#each plugins as plugin (plugin.name)}
			<PluginCard
				name={plugin.name}
				title={plugin.title}
				hosts={plugin.hosts}
				accent={plugin.accent}
				source={plugin.source}
				author={plugin.author}
				state={plugin.state}
				draft={plugin.draft}
				hasView={plugin.hasView}
				runCount={plugin.runCount}
				href={resolve('/(app)/plugins/[name]', { name: plugin.name })}
			/>
		{/each}
	</div>
{/snippet}

<Page
	variant="detail"
	title="Plugins"
	description="Whole tasks on a site in one call. Community plugins come with Homebrowser; your agents save their own and fork the community ones. You review, activate and disable them here."
>
	<Boundary>
		{@const data = await getPlugins()}
		{@const shown = data.plugins.filter(matches)}
		{@const mine = shown.filter((plugin) => plugin.source !== 'community')}
		{@const community = shown.filter((plugin) => plugin.source === 'community')}
		{#if !data.configured}
			<Callout
				tone="warning"
				title="Plugins are off on this relay"
				description="Set RUNNER_URL and RUNNER_SHARED_SECRET (the script runner service in compose.relay.yml) to let agents run plugins."
			/>
		{/if}

		<label class="relative block max-w-sm">
			<span class="sr-only">Search plugins</span>
			<Search
				class="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
				aria-hidden="true"
			/>
			<Input bind:value={query} placeholder="Search by site or task" class="pl-8" />
		</label>

		<section class="flex flex-col gap-3" aria-labelledby="own-plugins">
			<div class="flex items-baseline justify-between gap-2">
				<h2 id="own-plugins" class="text-sm font-semibold">Yours</h2>
				<span class="text-xs text-muted-foreground">Saved by your agents, and your forks</span>
			</div>
			{#if mine.length}
				{@render grid(mine)}
			{:else}
				<div class="rounded-xl border border-dashed">
					<EmptyState
						title={query ? 'No match' : 'None yet'}
						description={query
							? 'None of your plugins matches this search.'
							: 'Ask your agent to turn a task it repeats into a plugin: it tries a script with script_run, then saves it with plugin_save. To change a community plugin, ask it to fork one.'}
					/>
				</div>
			{/if}
		</section>

		<section class="flex flex-col gap-3" aria-labelledby="community-plugins">
			<div class="flex items-baseline justify-between gap-2">
				<h2 id="community-plugins" class="text-sm font-semibold">Community</h2>
				<span class="text-xs text-muted-foreground">
					Published in the Homebrowser repository, ready to use
				</span>
			</div>
			{#if community.length}
				{@render grid(community)}
			{:else}
				<div class="rounded-xl border border-dashed">
					<EmptyState title="No match" description="No community plugin matches this search." />
				</div>
			{/if}
		</section>
	</Boundary>
</Page>
