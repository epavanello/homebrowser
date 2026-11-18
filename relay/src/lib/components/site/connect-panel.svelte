<script lang="ts">
	import CircleCheck from '@lucide/svelte/icons/circle-check';
	import CodeBlock from './code-block.svelte';

	/** How to connect a client: the URL and command to copy, then a line per client */
	type Props = { mcpUrl: string; command: string; clients: string[] };

	let { mcpUrl, command, clients }: Props = $props();
</script>

<div class="grid gap-6 md:grid-cols-2" data-slot="connect-panel">
	<div class="flex min-w-0 flex-col gap-4">
		<CodeBlock label="MCP URL of your relay" code={mcpUrl} />
		<CodeBlock label="Claude Code" code={command} />
	</div>
	<ul class="flex flex-col gap-3 text-sm">
		{#each clients as line (line)}
			<li class="flex gap-2">
				<CircleCheck class="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" />
				<span class="text-pretty text-muted-foreground">{line}</span>
			</li>
		{/each}
	</ul>
</div>
