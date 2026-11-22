<script lang="ts" module>
	import { tv } from 'tailwind-variants';

	export const agentViewHistoryVariants = tv({
		slots: {
			root: 'flex flex-col gap-1 text-xs',
			item: 'flex flex-col gap-1 rounded-md border px-2 py-1.5',
			head: 'flex items-center gap-2',
			label: 'min-w-0 flex-1 truncate font-mono',
			outcome: 'shrink-0 rounded-sm px-1.5 py-0.5 text-[10px] font-medium tracking-wide uppercase'
		},
		variants: {
			tone: {
				success: { outcome: 'bg-success/15 text-success' },
				pending: { item: 'border-warning/40 bg-warning/5', outcome: 'bg-warning/15 text-warning' },
				error: { outcome: 'bg-destructive/15 text-destructive' },
				neutral: { outcome: 'bg-muted text-muted-foreground' }
			}
		},
		defaultVariants: { tone: 'neutral' }
	});

	type Tone = 'success' | 'pending' | 'error' | 'neutral';

	const toneOf = (outcome: string): Tone =>
		outcome === 'done' || outcome === 'approved'
			? 'success'
			: outcome === 'needs approval' || outcome === 'running'
				? 'pending'
				: outcome === 'decided' || outcome === 'rejected'
					? 'neutral'
					: 'error';
</script>

<script lang="ts">
	import ShieldAlert from '@lucide/svelte/icons/shield-alert';
	import { Button } from '#lib/components/ui/button/index.js';
	import type { HistoryEntry } from '#lib/live/agent-view.svelte.ts';

	/**
	 * The owner's last actions through the agent view, each with the outcome the agent would
	 * get. One the guard parked shows its approval right here (summary, reasons), decided with
	 * the same message as the approval cards.
	 */
	type Props = {
		entries: HistoryEntry[];
		canApprove: boolean;
		approveUrl: (id: string) => string;
		decide: (id: string, decision: 'approve' | 'reject') => void;
	};

	let { entries, canApprove, approveUrl, decide }: Props = $props();
</script>

<ol class={agentViewHistoryVariants().root()} aria-label="Recent agent-view actions">
	{#each entries as entry (entry.id)}
		{@const styles = agentViewHistoryVariants({ tone: toneOf(entry.outcome) })}
		<li class={styles.item()}>
			<div class={styles.head()}>
				<span class={styles.label()}>{entry.label}</span>
				<span class={styles.outcome()}>{entry.outcome}</span>
			</div>
			{#if entry.message}
				<p class="text-muted-foreground">{entry.message}</p>
			{/if}
			{#if entry.outcome === 'needs approval' && entry.review && entry.approvalId}
				<div class="flex items-start gap-1.5">
					<ShieldAlert class="mt-0.5 size-3.5 shrink-0 text-warning" />
					<div class="flex min-w-0 flex-col gap-0.5">
						<p class="font-medium text-pretty">{entry.review.summary}</p>
						{#each entry.review.reasons as reason (reason)}
							<p class="text-muted-foreground">{reason}</p>
						{/each}
					</div>
				</div>
				{@const id = entry.approvalId}
				<div class="flex flex-wrap gap-1">
					{#if canApprove}
						<Button size="xs" onclick={() => decide(id, 'approve')}>Approve</Button>
						<Button size="xs" variant="outline" onclick={() => decide(id, 'reject')}>Reject</Button>
					{:else}
						<Button size="xs" href={approveUrl(id)} target="_blank" rel="noopener"
							>Review on the relay site</Button
						>
					{/if}
				</div>
			{/if}
		</li>
	{/each}
</ol>
