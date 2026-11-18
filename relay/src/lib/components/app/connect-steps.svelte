<script lang="ts">
	import CopyButton from './copy-button.svelte';
	import Mono from './mono.svelte';

	/** How to add this relay to an MCP client: the URL to copy, then a line per client */
	let { mcpUrl }: { mcpUrl: string } = $props();

	const command = $derived(`claude mcp add --transport http homebrowser ${mcpUrl}`);
</script>

<div class="flex flex-col gap-3 text-sm" data-slot="connect-steps">
	<div class="flex min-w-0 items-center gap-2">
		<Mono value={mcpUrl} truncate />
		<CopyButton value={mcpUrl} label="Copy MCP URL" />
	</div>
	<ol class="flex list-decimal flex-col gap-1.5 pl-5 text-muted-foreground">
		<li>
			Claude (web, desktop, mobile): Settings → Connectors → Add custom connector → paste the URL →
			Connect.
		</li>
		<li>
			Claude Code: run this, then <Mono value="/mcp" /> to sign in.
			<span class="mt-1 flex min-w-0 items-center gap-1 text-foreground">
				<Mono value={command} truncate /><CopyButton value={command} label="Copy command" />
			</span>
		</li>
		<li>Each client starts on the machine you choose; ask it to switch to another one.</li>
	</ol>
</div>
