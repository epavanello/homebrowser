<script lang="ts">
	import type { Snippet } from 'svelte';
	import Logo from '#lib/components/app/logo.svelte';
	import type { SiteLink } from './types.ts';

	/**
	 * Top bar of the public site: the wordmark, links (from `md` up), actions. A link to a page
	 * (not an anchor) under `current` is marked as the current one.
	 */
	let { links, actions, current }: { links: SiteLink[]; actions?: Snippet; current?: string } =
		$props();

	const isCurrent = (href: string) =>
		!href.includes('#') && !!current && (current === href || current.startsWith(`${href}/`));
</script>

<header class="sticky top-0 z-30 border-b bg-background/90 backdrop-blur" data-slot="site-header">
	<div class="mx-auto flex h-14 max-w-5xl items-center gap-8 px-4 sm:px-6">
		<a href="/" class="rounded-sm" aria-label="Homebrowser home"><Logo /></a>
		<nav aria-label="Main" class="hidden items-center gap-5 text-sm text-muted-foreground md:flex">
			{#each links as link (link.href)}
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- in-page anchors -->
				<a
					href={link.href}
					class="hover:text-foreground aria-[current=page]:font-medium aria-[current=page]:text-foreground"
					aria-current={isCurrent(link.href) ? 'page' : undefined}>{link.label}</a
				>
			{/each}
		</nav>
		{#if actions}<div class="ml-auto flex items-center gap-2">{@render actions()}</div>{/if}
	</div>
</header>
