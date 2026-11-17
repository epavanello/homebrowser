<script lang="ts">
	import { resolve } from '$app/paths';
	import { Boundary, Page, RelativeTime, Section, StatusBadge } from '#lib/components/app/index.ts';
	import { watchApprovals } from '#lib/functions/approvals.remote.ts';
</script>

<Page
	variant="detail"
	title="Approvals"
	description="Actions the guard stopped (pay, buy, book, send, delete). Only you decide; the agent cannot."
>
	<Boundary>
		{@const approvals = await watchApprovals()}
		<Section variant="flush">
			{#if approvals.length === 0}
				<p class="p-4 text-sm text-muted-foreground">No approvals yet.</p>
			{:else}
				<ul class="divide-y text-sm">
					{#each approvals as approval (approval.id)}
						<li>
							<a
								href={resolve('/(app)/approvals/[id]', { id: approval.id })}
								class="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 hover:bg-muted/50"
							>
								<span class="w-20 shrink-0 text-xs text-muted-foreground"
									><RelativeTime value={approval.createdAt} interactive={false} /></span
								>
								<span class="min-w-0 flex-1 truncate font-medium">{approval.summary}</span>
								<span class="text-xs text-muted-foreground">{approval.machineName}</span>
								<StatusBadge status={approval.status} />
							</a>
						</li>
					{/each}
				</ul>
			{/if}
		</Section>
	</Boundary>
</Page>
