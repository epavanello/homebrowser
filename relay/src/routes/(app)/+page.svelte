<script lang="ts">
	import Monitor from '@lucide/svelte/icons/monitor';
	import { resolve } from '$app/paths';
	import {
		ActivityList,
		Boundary,
		Callout,
		CopyButton,
		KeyValueList,
		Mono,
		Page,
		Section,
		StatusBadge
	} from '#lib/components/app/index.ts';
	import { Button } from '#lib/components/ui/button/index.js';
	import { watchOverview } from '#lib/functions/overview.remote.ts';
</script>

<Page variant="detail" title="Overview" description="Your browser at home, ready for your agent.">
	{#snippet actions()}
		<Button href={resolve('/(app)/live')} icon={Monitor}>Open live view</Button>
	{/snippet}
	<Boundary>
		{@const overview = await watchOverview()}
		{#if overview.handoff}
			<Callout tone="warning" title="The agent needs you: {overview.handoff.reason}">
				{#snippet action()}<Button size="sm" href={resolve('/(app)/live')}>Take over</Button
					>{/snippet}
			</Callout>
		{/if}
		{#each overview.approvals as approval (approval.id)}
			<Callout
				tone="warning"
				title="Approval needed: {approval.summary}"
				description={approval.reasons.join(' ')}
			>
				{#snippet action()}
					<Button size="sm" href={resolve('/(app)/approvals/[id]', { id: approval.id })}
						>Review</Button
					>
				{/snippet}
			</Callout>
		{/each}

		<Section
			title="Home browser"
			description="The daemon on your Raspberry Pi dials out to this relay."
		>
			{#snippet actions()}<StatusBadge
					status={overview.daemon.online ? 'online' : 'offline'}
				/>{/snippet}
			{#if overview.daemon.online}
				<KeyValueList
					items={[
						{ label: 'Browser', value: overview.daemon.browser },
						{ label: 'Connected', value: overview.daemon.connectedAt, type: 'datetime' },
						{
							label: 'Open tabs',
							value: overview.daemon.tabs.map((tab) => tab.title || tab.url),
							type: 'list'
						},
						{ label: 'Watching now', value: String(overview.viewers) }
					]}
				/>
			{:else}
				<div class="flex flex-col gap-3 text-sm">
					<p class="text-muted-foreground">
						Start the daemon at home (<Mono value="docker compose -f compose.daemon.yml up -d" />)
						with:
					</p>
					<KeyValueList
						items={[
							{ label: 'RELAY_URL', value: overview.relayUrl, type: 'mono', copy: true },
							{
								label: 'DAEMON_TOKEN',
								value: overview.daemonTokenSet
									? 'the same value as on the relay'
									: 'not set on the relay yet'
							}
						]}
					/>
					{#if !overview.daemonTokenSet}
						<Callout
							tone="danger"
							title="DAEMON_TOKEN is not set on the relay"
							description="Generate one (openssl rand -hex 32), set it on both containers and restart."
						/>
					{/if}
				</div>
			{/if}
		</Section>

		<Section
			title="Connect Claude"
			description="Add the relay as a custom connector; sign in with your passkey when asked."
		>
			<div class="flex flex-col gap-3 text-sm">
				<div class="flex items-center gap-2">
					<Mono value={overview.mcpUrl} />
					<CopyButton value={overview.mcpUrl} label="Copy MCP URL" />
				</div>
				<ol class="flex list-decimal flex-col gap-1 pl-5 text-muted-foreground">
					<li>
						Claude (web, desktop, mobile): Settings → Connectors → Add custom connector → paste the
						URL → Connect.
					</li>
					<li>
						Claude Code: <Mono
							value={`claude mcp add --transport http homebrowser ${overview.mcpUrl}`}
						/>, then
						<Mono value="/mcp" /> to sign in.
					</li>
					<li>Ask: “Find the cheapest Rome → Milan train tomorrow morning on the home browser.”</li>
				</ol>
			</div>
		</Section>

		<Section title="Recent activity" variant="flush">
			{#snippet actions()}
				<Button variant="ghost" size="sm" href={resolve('/(app)/activity')}>All activity</Button>
			{/snippet}
			<ActivityList items={overview.activity} />
		</Section>
	</Boundary>
</Page>
