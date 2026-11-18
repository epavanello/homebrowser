<script lang="ts">
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { brand } from '#lib/brand.ts';
	import { SiteFooter, SiteHeader } from '#lib/components/site/index.ts';
	import { Button } from '#lib/components/ui/button/index.js';
	import { LICENSE, links } from './content.ts';
	import type { LayoutProps } from './$types';

	let { children }: LayoutProps = $props();
</script>

<div class="flex min-h-svh flex-col">
	<SiteHeader {links} current={page.url.pathname}>
		{#snippet actions()}
			<Button size="sm" variant="ghost" class="md:hidden" href={resolve('/(site)/directory')}>
				Plugins
			</Button>
			<Button size="sm" variant="outline" href={resolve('/(auth)/login')}>Sign in</Button>
		{/snippet}
	</SiteHeader>
	<main id="main" class="flex flex-1 flex-col">{@render children()}</main>
	<SiteFooter
		links={[
			...links,
			{ label: 'GitHub', href: brand.repository },
			{ label: 'Sign in', href: '/login' }
		]}
		note="Self-hosted. Licensed under {LICENSE}."
	/>
</div>
