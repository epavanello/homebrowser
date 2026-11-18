<script lang="ts">
	import ItemList from './item-list.svelte';
	import { humanize } from './status.ts';

	/** The activity log: what happened, its detail, when and by which client, the outcome */
	type Item = {
		id: string;
		at: Date;
		kind: string;
		action: string;
		detail: string;
		outcome: string;
		clientName: string | null;
	};
	let { items }: { items: Item[] } = $props();
</script>

<ItemList
	variant="inset"
	label="Activity"
	empty="Nothing yet."
	items={items.map((item) => ({
		id: item.id,
		title: `${humanize(item.kind)} · ${humanize(item.action)}`,
		description: item.detail,
		time: item.at,
		details: [item.clientName],
		status: item.outcome === 'ok' ? undefined : item.outcome
	}))}
/>
