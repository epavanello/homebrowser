<script lang="ts">
	import type { Snippet } from 'svelte';
	import Logo from './logo.svelte';

	/** Sign-in, setup and consent frame: one centred card on the dot-grid floor */
	let { children }: { children: Snippet } = $props();
</script>

<div
	class="flex min-h-svh flex-col items-center justify-center gap-6 bg-muted/40 bg-forge-grid px-4 py-10"
	data-slot="auth-frame"
>
	<a href="/" class="rounded-sm"><Logo /></a>
	<main class="flex w-full max-w-sm flex-col gap-5 rounded-lg border bg-card p-6 shadow-plate">
		{@render children()}
	</main>
</div>
