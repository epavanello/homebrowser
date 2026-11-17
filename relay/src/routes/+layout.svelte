<script lang="ts">
	import './layout.css';
	import { ModeWatcher } from 'mode-watcher';
	import { brand } from '#lib/brand.ts';
	import { Toaster } from '#lib/components/ui/sonner/index.js';
	import * as Tooltip from '#lib/components/ui/tooltip/index.js';
	import type { LayoutProps } from './$types';

	let { children }: LayoutProps = $props();
</script>

<svelte:head>
	<title>{brand.name}</title>
	<meta name="robots" content="noindex, nofollow" />
</svelte:head>

<ModeWatcher disableHeadScriptInjection />
<Tooltip.Provider delayDuration={300}>{@render children()}</Tooltip.Provider>
<Toaster />
