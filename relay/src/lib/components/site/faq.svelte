<script lang="ts">
	import Disclosure from '#lib/components/app/disclosure.svelte';
	import type { Question } from './types.ts';

	/**
	 * Questions and answers as native disclosures: the answers are in the HTML (search engines
	 * and AI assistants read them) and open without JavaScript.
	 */
	let { items }: { items: Question[] } = $props();
</script>

<div class="flex max-w-3xl flex-col gap-2" data-slot="faq">
	{#each items as item (item.question)}
		<Disclosure title={item.question}>
			<p class="text-sm text-pretty text-muted-foreground">{item.answer}</p>
		</Disclosure>
	{/each}
</div>
