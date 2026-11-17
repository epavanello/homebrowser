<script lang="ts">
	import ShieldAlert from '@lucide/svelte/icons/shield-alert';
	import { Button } from '#lib/components/ui/button/index.js';
	import type { LiveApproval } from '#lib/live/types.ts';

	/**
	 * One sensitive action waiting for the owner: what, where, why the guard stopped it, the
	 * agent's own words (marked as such), and a screenshot with the target outlined.
	 */
	type Props = {
		approval: LiveApproval;
		canApprove: boolean;
		/** Where approvals happen when this viewer may not approve (relay site) */
		approveUrl: string;
		decide: (id: string, decision: 'approve' | 'reject') => void;
	};

	let { approval, canApprove, approveUrl, decide }: Props = $props();

	const box = $derived(approval.box);
	const outline = $derived(
		box
			? `left:${(box.x / box.viewportWidth) * 100}%;top:${(box.y / box.viewportHeight) * 100}%;width:${(box.width / box.viewportWidth) * 100}%;height:${(box.height / box.viewportHeight) * 100}%`
			: ''
	);
	const minutesLeft = $derived(Math.max(0, Math.round((approval.expiresAt - Date.now()) / 60_000)));
</script>

<section
	class="flex flex-col gap-3 rounded-lg border border-warning/40 bg-warning/5 p-3 text-sm"
	data-slot="approval-card"
	aria-label="Approval request"
>
	<header class="flex items-start gap-2">
		<ShieldAlert class="mt-0.5 size-4 shrink-0 text-warning" />
		<div class="flex min-w-0 flex-col gap-0.5">
			<p class="font-medium text-pretty">{approval.summary}</p>
			<p class="text-xs text-muted-foreground">
				{approval.clientName ?? 'The agent'} asks for your approval · expires in {minutesLeft} min
			</p>
		</div>
	</header>
	<ul class="flex list-disc flex-col gap-0.5 pl-9 text-xs text-muted-foreground">
		{#each approval.reasons as reason (reason)}<li>{reason}</li>{/each}
	</ul>
	{#if approval.intent}
		<p class="rounded-md bg-muted px-3 py-2 text-xs">
			<span class="text-muted-foreground">The agent says:</span>
			{approval.intent}
		</p>
	{/if}
	{#if approval.screenshot}
		<div class="relative overflow-hidden rounded-md border">
			<img
				src="data:image/jpeg;base64,{approval.screenshot}"
				alt="The page when the action was requested"
				class="block w-full"
			/>
			{#if box}
				<div
					class="pointer-events-none absolute rounded-sm outline-3 outline-offset-2 outline-warning"
					style={outline}
				></div>
			{/if}
		</div>
	{/if}
	<p class="truncate font-mono text-xs text-muted-foreground" title={approval.url}>
		{approval.url}
	</p>
	{#if canApprove}
		<div class="flex flex-wrap gap-2">
			<Button onclick={() => decide(approval.id, 'approve')}>Approve</Button>
			<Button variant="outline" onclick={() => decide(approval.id, 'reject')}>Reject</Button>
		</div>
	{:else}
		<Button href={approveUrl} target="_blank" rel="noopener">Review on the relay site</Button>
	{/if}
</section>
