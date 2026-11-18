<script lang="ts">
	import { page } from '$app/state';
	import { brand } from '#lib/brand.ts';
	import { EmptyState } from '#lib/components/app/index.ts';
	import { Button } from '#lib/components/ui/button/index.js';
</script>

<svelte:head>
	<title>Error {page.status} · {brand.name}</title>
	<meta name="robots" content="noindex, nofollow" />
</svelte:head>

<EmptyState
	variant="page"
	title={page.error?.message ?? 'Something went wrong'}
	description="Error {page.status}"
>
	{#snippet action()}<Button href="/" variant="outline">Home</Button>{/snippet}
</EmptyState>
