<script lang="ts">
	import { Page } from '#lib/components/app/index.ts';
	import LiveView from '#lib/components/live/live-view.svelte';
	import { liveSocketUrl } from '#lib/functions/live.remote.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<Page
	title="Live"
	description="Your home browser, live. Click and type as if you were there; the agent pauses while you do."
>
	<LiveView getSocketUrl={() => liveSocketUrl()} siteUrl={data.siteUrl} />
</Page>
