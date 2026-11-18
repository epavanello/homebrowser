<script lang="ts">
	import PluginView from '#lib/components/plugin-view/plugin-view.svelte';
	import type { ViewPayload } from '#lib/plugin-view/spec.ts';

	let {
		state,
		openLink
	}: { state: { payload: ViewPayload | null }; openLink: (url: string) => void } = $props();
</script>

<PluginView payload={state.payload} {openLink} />
