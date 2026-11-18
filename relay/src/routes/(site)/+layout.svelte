<script lang="ts">
	import { resolve } from '$app/paths';
	import { SiteFooter, SiteHeader } from '#lib/components/site/index.ts';
	import { Button } from '#lib/components/ui/button/index.js';
	import { LICENSE, links } from './content.ts';
	import type { LayoutProps } from './$types';

	let { children }: LayoutProps = $props();
</script>

<div class="flex min-h-svh flex-col">
	<SiteHeader {links}>
		{#snippet actions()}
			<Button size="sm" variant="outline" href={resolve('/(auth)/login')}>Sign in</Button>
		{/snippet}
	</SiteHeader>
	<main id="main" class="flex flex-1 flex-col">{@render children()}</main>
	<SiteFooter
		links={[...links, { label: 'Sign in', href: '/login' }]}
		note="Self-hosted. Licensed under {LICENSE}."
	/>
</div>
