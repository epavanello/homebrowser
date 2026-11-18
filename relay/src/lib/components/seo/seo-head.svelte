<script lang="ts">
	import { brand } from '#lib/brand.ts';
	import JsonLd from './json-ld.svelte';

	/**
	 * The head of a public page: title, description, canonical URL (from the relay's `ORIGIN`),
	 * Open Graph, Twitter card, robots and optional JSON-LD. App pages use `Page`, which is
	 * always noindex.
	 */
	type Props = {
		/** Page title; the brand is appended (`Security · Homebrowser`) unless `exactTitle` */
		title: string;
		description: string;
		exactTitle?: boolean;
		/** Public origin of the relay (`ORIGIN`), without trailing slash */
		origin: string;
		/** Path of the page (`/`) */
		path: string;
		/** Root-relative image, 1200×630 PNG */
		image?: string;
		jsonLd?: Record<string, unknown>[];
	};

	let {
		title,
		description,
		exactTitle = false,
		origin,
		path,
		image = '/og.png',
		jsonLd = []
	}: Props = $props();

	const fullTitle = $derived(exactTitle ? title : `${title} · ${brand.name}`);
	const url = $derived(`${origin}${path}`);
	const imageUrl = $derived(`${origin}${image}`);
	const imageAlt = `${brand.name}: ${brand.tagline}`;
</script>

<svelte:head>
	<title>{fullTitle}</title>
	<meta name="description" content={description} />
	<meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1" />
	<link rel="canonical" href={url} />
	<meta property="og:type" content="website" />
	<meta property="og:url" content={url} />
	<meta property="og:site_name" content={brand.name} />
	<meta property="og:locale" content="en_US" />
	<meta property="og:title" content={fullTitle} />
	<meta property="og:description" content={description} />
	<meta property="og:image" content={imageUrl} />
	<meta property="og:image:type" content="image/png" />
	<meta property="og:image:width" content="1200" />
	<meta property="og:image:height" content="630" />
	<meta property="og:image:alt" content={imageAlt} />
	<meta name="twitter:card" content="summary_large_image" />
	<meta name="twitter:title" content={fullTitle} />
	<meta name="twitter:description" content={description} />
	<meta name="twitter:image" content={imageUrl} />
	<meta name="twitter:image:alt" content={imageAlt} />
</svelte:head>

{#each jsonLd as item, index (index)}
	<JsonLd {item} />
{/each}
