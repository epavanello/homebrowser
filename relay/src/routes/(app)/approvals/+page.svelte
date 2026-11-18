<script lang="ts">
	import { resolve } from '$app/paths';
	import { Boundary, ItemList, Page, Section } from '#lib/components/app/index.ts';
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
			<ItemList
				variant="inset"
				label="Approvals"
				empty="No approvals yet."
				items={approvals.map((approval) => ({
					id: approval.id,
					title: approval.summary,
					details: [approval.machineName],
					time: approval.createdAt,
					status: approval.status,
					href: resolve('/(app)/approvals/[id]', { id: approval.id })
				}))}
			/>
		</Section>
	</Boundary>
</Page>
