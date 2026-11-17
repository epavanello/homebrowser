<script lang="ts">
	import { page } from '$app/state';
	import { EmptyState } from '#lib/components/app/index.ts';
	import { Button } from '#lib/components/ui/button/index.js';
</script>

<EmptyState
	variant="page"
	title={page.error?.message ?? 'Something went wrong'}
	description="Error {page.status}"
>
	{#snippet action()}<Button href="/" variant="outline">Home</Button>{/snippet}
</EmptyState>
