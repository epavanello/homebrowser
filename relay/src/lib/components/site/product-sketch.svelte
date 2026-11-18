<script lang="ts">
	import Bot from '@lucide/svelte/icons/bot';
	import Lock from '@lucide/svelte/icons/lock';
	import ShieldAlert from '@lucide/svelte/icons/shield-alert';
	import { buttonVariants } from '#lib/components/ui/button/index.js';

	/**
	 * The hero illustration (decorative): the agent asks to pay, the machine's browser shows the
	 * checkout, and the guard's approval card waits for the owner.
	 */
	const bar = 'h-2 rounded-full bg-muted-foreground/15';
</script>

<div class="relative flex flex-col gap-3" aria-hidden="true" data-slot="product-sketch">
	<p
		class="flex w-fit max-w-full items-center gap-2 rounded-lg border bg-card px-3 py-2 text-sm shadow-plate"
	>
		<Bot class="size-4 shrink-0 text-primary" />
		<span class="truncate"><span class="mono">browser_click</span> “Pay €48.90”</span>
	</p>
	<div class="overflow-hidden rounded-lg border bg-card shadow-plate">
		<div class="flex items-center gap-2 border-b bg-muted/60 px-3 py-2">
			<span class="flex gap-1">
				{#each [1, 2, 3] as dot (dot)}<span class="size-2 rounded-full bg-muted-foreground/30"
					></span>{/each}
			</span>
			<span
				class="flex min-w-0 flex-1 items-center gap-1.5 rounded-sm bg-background px-2 py-0.5 text-xs text-muted-foreground"
			>
				<Lock class="size-3 shrink-0" /><span class="truncate">shop.example.com/checkout</span>
			</span>
		</div>
		<div class="flex flex-col gap-3 p-4">
			<div class={[bar, 'w-2/5 bg-foreground/20']}></div>
			<div class={[bar, 'w-4/5']}></div>
			<div class={[bar, 'w-3/5']}></div>
			<span
				class="w-fit rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground outline-3 outline-offset-2 outline-warning"
				>Pay €48.90</span
			>
		</div>
	</div>
	<div
		class="flex flex-col gap-2 rounded-lg border border-warning/40 bg-card p-3 text-sm shadow-plate sm:ml-10"
	>
		<p class="flex items-center gap-2 font-medium">
			<ShieldAlert class="size-4 text-warning" />Approval needed
		</p>
		<p class="text-muted-foreground">
			The guard stopped a payment on shop.example.com. Only you can let it run.
		</p>
		<div class="flex gap-2">
			<span class={buttonVariants({ size: 'sm' })}>Approve</span>
			<span class={buttonVariants({ size: 'sm', variant: 'outline' })}>Reject</span>
		</div>
	</div>
</div>
