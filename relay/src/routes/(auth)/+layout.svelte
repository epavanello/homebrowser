<script lang="ts">
	import { AuthFrame } from '#lib/components/app/index.ts';
	import type { LayoutProps } from './$types';

	let { children }: LayoutProps = $props();
</script>

<AuthFrame>{@render children()}</AuthFrame>
