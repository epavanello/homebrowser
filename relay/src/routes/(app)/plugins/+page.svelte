<script lang="ts">
	import { resolve } from '$app/paths';
	import { Boundary, Callout, ItemList, Page, Section } from '#lib/components/app/index.ts';
	import { getPlugins } from '#lib/functions/plugins.remote.ts';
</script>

<Page
	variant="detail"
	title="Plugins"
	description="Scripts your agents saved to do a whole task on a site in one call. Agents add versions; you activate, edit, disable or delete them."
>
	<Boundary>
		{@const data = await getPlugins()}
		{#if !data.configured}
			<Callout
				tone="warning"
				title="Plugins are off on this relay"
				description="Set RUNNER_URL and RUNNER_SHARED_SECRET (the script runner service in compose.relay.yml) to let agents run plugins."
			/>
		{/if}
		<Section variant="flush">
			<ItemList
				variant="inset"
				label="Plugins"
				empty="No plugins yet. Agents save them with plugin_save after trying a script."
				items={data.plugins.map((plugin) => ({
					id: plugin.name,
					title: plugin.name,
					description: plugin.title,
					time: plugin.updatedAt,
					details: [
						plugin.hosts.join(', '),
						`${plugin.runCount} ${plugin.runCount === 1 ? 'run' : 'runs'}${plugin.failCount ? `, ${plugin.failCount} failed` : ''}`
					],
					status: plugin.state,
					href: resolve('/(app)/plugins/[name]', { name: plugin.name })
				}))}
			/>
		</Section>
	</Boundary>
</Page>
