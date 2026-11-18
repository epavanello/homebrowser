<script lang="ts">
	import { brand } from '#lib/brand.ts';
	import Logo from '#lib/components/app/logo.svelte';
	import type { SiteLink } from './types.ts';

	/** Footer of the public site: the wordmark and tagline, links, one note (license) */
	let { links, note }: { links: SiteLink[]; note?: string } = $props();
</script>

<footer class="border-t bg-muted/40" data-slot="site-footer">
	<div
		class="mx-auto flex max-w-5xl flex-col gap-6 px-4 py-10 text-sm sm:flex-row sm:items-start sm:justify-between sm:px-6"
	>
		<div class="flex flex-col gap-2">
			<Logo />
			<p class="text-muted-foreground">{brand.tagline}</p>
			{#if note}<p class="text-xs text-muted-foreground">{note}</p>{/if}
		</div>
		<nav aria-label="Footer" class="flex flex-wrap gap-x-5 gap-y-2">
			{#each links as link (link.href)}
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- site links and anchors -->
				<a href={link.href} class="text-muted-foreground hover:text-foreground">{link.label}</a>
			{/each}
		</nav>
	</div>
</footer>
