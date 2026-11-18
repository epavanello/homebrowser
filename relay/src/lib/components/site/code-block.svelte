<script lang="ts">
	import CopyButton from '#lib/components/app/copy-button.svelte';

	/** One labelled command or URL in monospace, with a copy button */
	let { label, code }: { label: string; code: string } = $props();
</script>

<figure class="flex flex-col gap-1.5" data-slot="code-block">
	<figcaption class="text-sm font-medium">{label}</figcaption>
	<div class="flex items-start gap-2 rounded-md border bg-card p-3 shadow-plate">
		<pre class="min-w-0 flex-1 overflow-x-auto mono whitespace-pre"><code>{code}</code></pre>
		<CopyButton value={code} label="Copy {label.toLowerCase()}" />
	</div>
</figure>
