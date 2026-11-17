<script lang="ts">
	import type { Snippet } from 'svelte';
	import Logo from './logo.svelte';

	/** Sign-in, setup and consent frame: one centred card on a muted floor */
	let { children }: { children: Snippet } = $props();
</script>

<div
	class="flex min-h-svh flex-col items-center justify-center gap-6 bg-muted/40 px-4 py-10"
	data-slot="auth-frame"
>
	<Logo />
	<main class="w-full max-w-sm rounded-lg border bg-card p-6 shadow-plate">
		{@render children()}
	</main>
</div>
