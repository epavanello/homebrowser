<script lang="ts">
	import Plus from '@lucide/svelte/icons/plus';
	import { resolve } from '$app/paths';
	import {
		ActivityList,
		Boundary,
		Callout,
		CopyButton,
		FormField,
		MachineCard,
		Mono,
		Page,
		RemoteForm,
		Section,
		TokenReveal
	} from '#lib/components/app/index.ts';
	import { Button } from '#lib/components/ui/button/index.js';
	import { createMachine, watchMachines } from '#lib/functions/machines.remote.ts';

	let adding = $state(false);
	let created = $state<{ name: string; slug: string; token: string } | null>(null);
</script>

<Page
	variant="detail"
	title="Machines"
	description="Your home browsers. Each MCP client works on one of them; you choose which when you connect it."
>
	{#snippet actions()}
		<Button icon={Plus} onclick={() => ((adding = true), (created = null))}>Add machine</Button>
	{/snippet}
	<Boundary>
		{@const overview = await watchMachines()}
		{#if created}
			<TokenReveal name={created.name} token={created.token} relayUrl={overview.relayUrl} />
		{:else if adding || overview.machines.length === 0}
			<Section
				title="Add a machine"
				description="A Raspberry Pi at home, a Mac at the office: any computer that runs the daemon."
			>
				<RemoteForm
					form={createMachine}
					submitLabel="Create and show its token"
					reset
					onSuccess={(result) => {
						if (result) created = result;
						adding = false;
					}}
				>
					<FormField
						field={createMachine.fields.name}
						type="text"
						label="Name"
						placeholder="Raspberry Pi di casa"
					/>
				</RemoteForm>
			</Section>
		{/if}

		{#each overview.machines as machine (machine.id)}
			{#if machine.handoff}
				<Callout
					tone="warning"
					title="{machine.name}: the agent needs you — {machine.handoff.reason}"
				>
					{#snippet action()}
						<Button size="sm" href={resolve('/(app)/m/[machine]/live', { machine: machine.slug })}
							>Take over</Button
						>
					{/snippet}
				</Callout>
			{/if}
			{#each machine.approvals as approval (approval.id)}
				<Callout
					tone="warning"
					title="{machine.name}: approval needed — {approval.summary}"
					description={approval.reasons.join(' ')}
				>
					{#snippet action()}
						<Button size="sm" href={resolve('/(app)/approvals/[id]', { id: approval.id })}
							>Review</Button
						>
					{/snippet}
				</Callout>
			{/each}
		{/each}

		{#if overview.machines.length > 0}
			<div class="grid gap-3 sm:grid-cols-2">
				{#each overview.machines as machine (machine.id)}
					<MachineCard
						name={machine.name}
						slug={machine.slug}
						online={machine.online}
						browser={machine.browser}
						lastConnectedAt={machine.lastConnectedAt}
						tabs={machine.tabs}
						waiting={machine.approvals.length + (machine.handoff ? 1 : 0)}
						liveHref={resolve('/(app)/m/[machine]/live', { machine: machine.slug })}
						detailHref={resolve('/(app)/m/[machine]', { machine: machine.slug })}
					/>
				{/each}
			</div>
		{/if}

		<Section
			title="Connect Claude"
			description="Add the relay as a custom connector; when it asks, sign in and pick the machine."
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
					<li>
						Each client starts on the machine you choose; ask it to switch (“use the office Mac”)
						and confirm.
					</li>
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
