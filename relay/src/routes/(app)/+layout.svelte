<script lang="ts">
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { AppNav } from '#lib/components/app/index.ts';
	import type { LayoutProps } from './$types';

	let { children, data }: LayoutProps = $props();

	const links = $derived([
		{ href: resolve('/(app)/machines'), label: 'Machines', match: '/machines' },
		{ href: resolve('/(app)/approvals'), label: 'Approvals', match: '/approvals' },
		{ href: resolve('/(app)/plugins'), label: 'Plugins', match: '/plugins' },
		{ href: resolve('/(app)/activity'), label: 'Activity', match: '/activity' },
		...(data.role === 'admin'
			? [{ href: resolve('/(app)/users'), label: 'Users', match: '/users' }]
			: []),
		{ href: resolve('/(app)/settings'), label: 'Settings', match: '/settings' }
	]);
</script>

<AppNav {links} current={page.url.pathname} />
<main>{@render children()}</main>
