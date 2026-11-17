<script lang="ts">
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { AppNav } from '#lib/components/app/index.ts';
	import type { LayoutProps } from './$types';

	let { children }: LayoutProps = $props();

	const links = [
		{ href: resolve('/(app)'), label: 'Overview', match: '/' },
		{ href: resolve('/(app)/live'), label: 'Live', match: '/live' },
		{ href: resolve('/(app)/approvals'), label: 'Approvals', match: '/approvals' },
		{ href: resolve('/(app)/activity'), label: 'Activity', match: '/activity' },
		{ href: resolve('/(app)/settings'), label: 'Settings', match: '/settings' }
	];
</script>

<AppNav {links} current={page.url.pathname} />
<main>{@render children()}</main>
