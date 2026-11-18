<script lang="ts">
	import Logo from './logo.svelte';

	/** Top bar of the owner's pages: logo and sections (scrolls sideways on phones) */
	type Link = { href: string; label: string; match: string };
	let { links, current }: { links: Link[]; current: string } = $props();

	const active = (link: Link) =>
		link.match === '/'
			? current === '/'
			: current === link.match || current.startsWith(`${link.match}/`);
</script>

<header class="sticky top-0 z-30 border-b bg-background/90 backdrop-blur" data-slot="app-nav">
	<nav
		class="mx-auto flex max-w-6xl items-center gap-4 overflow-x-auto px-4 py-2 md:px-6"
		aria-label="Sections"
	>
		<a href={links[0]?.href ?? '/'} class="shrink-0 rounded-sm" aria-label="Homebrowser home"
			><Logo responsive /></a
		>
		<ul class="flex items-center gap-1 text-sm">
			{#each links as link (link.href)}
				<li>
					<a
						href={link.href}
						aria-current={active(link) ? 'page' : undefined}
						class={[
							'rounded-md px-2.5 py-1.5 whitespace-nowrap hover:bg-muted',
							active(link) ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground'
						]}>{link.label}</a
					>
				</li>
			{/each}
		</ul>
	</nav>
</header>
