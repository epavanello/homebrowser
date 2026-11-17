<script lang="ts">
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { Boundary, KeyValueList, Page, Section, StatusBadge } from '#lib/components/app/index.ts';
	import ApprovalCard from '#lib/components/live/approval-card.svelte';
	import { attempt } from '#lib/core/attempt.ts';
	import { decide, watchApproval } from '#lib/functions/approvals.remote.ts';

	const approvalId = $derived(page.params.id!);

	const answer = (id: string, decision: 'approve' | 'reject') =>
		attempt(
			decide({ id, approve: decision === 'approve' }),
			decision === 'approve' ? 'Approved: the action ran' : 'Rejected'
		);
</script>

<Page
	variant="narrow"
	title="Approve an action"
	description="The agent is waiting for your decision. Approving runs exactly this action, once."
	back={{ href: resolve('/(app)/approvals'), label: 'Approvals' }}
>
	<Boundary>
		{@const view = await watchApproval(approvalId)}
		{#if view.status === 'pending'}
			<ApprovalCard approval={view} canApprove approveUrl="" decide={answer} />
		{:else}
			<Section title={view.summary}>
				{#snippet actions()}<StatusBadge status={view.status} />{/snippet}
				<KeyValueList
					items={[
						{ label: 'Page', value: view.url, type: 'mono' },
						{ label: 'Why', value: view.reasons, type: 'list' },
						{ label: 'The agent said', value: view.intent },
						{ label: 'Asked', value: new Date(view.createdAt), type: 'datetime' },
						{
							label: 'Decided in',
							value:
								view.decidedVia === 'chat'
									? 'the chat panel'
									: view.decidedVia
										? 'the relay site'
										: null
						},
						{ label: 'Outcome', value: view.outcome }
					]}
				/>
			</Section>
		{/if}
	</Boundary>
</Page>
