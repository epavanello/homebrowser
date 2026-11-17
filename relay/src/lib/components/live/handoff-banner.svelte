<script lang="ts">
	import Hand from '@lucide/svelte/icons/hand';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import type { LiveHandoff } from '#lib/live/types.ts';

	/** The agent handed the wheel to the owner; they act in the view below, then give it back */
	type Props = {
		handoff: LiveHandoff;
		answer: (id: string, action: 'done' | 'cancel', note: string) => void;
	};

	let { handoff, answer }: Props = $props();
	let note = $state('');
</script>

<section
	class="flex flex-col gap-3 rounded-lg border border-primary/40 bg-primary/5 p-3 text-sm"
	data-slot="handoff-banner"
	aria-label="The agent needs you"
>
	<header class="flex items-start gap-2">
		<Hand class="mt-0.5 size-4 shrink-0 text-primary" />
		<div class="flex flex-col gap-0.5">
			<p class="font-medium">Your turn: {handoff.reason}</p>
			<p class="text-xs text-muted-foreground">
				{handoff.clientName ?? 'The agent'} waits. Use the browser below, then hand control back.
			</p>
		</div>
	</header>
	<Textarea
		bind:value={note}
		rows={2}
		maxlength={1000}
		placeholder="Optional note for the agent (never type passwords here)"
	/>
	<div class="flex flex-wrap gap-2">
		<Button onclick={() => answer(handoff.id, 'done', note)}>Done, give control back</Button>
		<Button variant="ghost" onclick={() => answer(handoff.id, 'cancel', note)}>Cancel</Button>
	</div>
</section>
