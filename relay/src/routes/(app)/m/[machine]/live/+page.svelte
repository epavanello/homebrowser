<script lang="ts">
	import { resolve } from '$app/paths';
	import { Page } from '#lib/components/app/index.ts';
	import LiveView from '#lib/components/live/live-view.svelte';
	import { liveSocketUrl } from '#lib/functions/live.remote.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<Page
	title="{data.machine.name} · live"
	description="Click and type as if you were there; the agent pauses while you do."
	back={{
		href: resolve('/(app)/m/[machine]', { machine: data.machine.slug }),
		label: data.machine.name
	}}
>
	{#key data.machine.slug}
		<LiveView getSocketUrl={() => liveSocketUrl(data.machine.slug)} siteUrl={data.siteUrl} />
	{/key}
</Page>
