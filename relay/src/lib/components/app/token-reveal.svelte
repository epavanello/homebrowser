<script lang="ts">
	import KeyRound from '@lucide/svelte/icons/key-round';
	import CopyButton from './copy-button.svelte';

	/**
	 * A machine's daemon token, shown once (creation, rotation), with the `.env` lines to paste
	 * on the machine and the command that starts the daemon.
	 */
	type Props = { name: string; token: string; relayUrl: string };
	let { name, token, relayUrl }: Props = $props();

	const env = $derived(`RELAY_URL=${relayUrl}\nDAEMON_TOKEN=${token}`);
</script>

<section
	class="flex flex-col gap-3 rounded-lg border border-success/40 bg-success/5 p-4 text-sm"
	data-slot="token-reveal"
>
	<header class="flex items-start gap-2">
		<KeyRound class="mt-0.5 size-4 shrink-0 text-success" />
		<div class="flex flex-col gap-0.5">
			<p class="font-medium">Token for {name}: copy it now</p>
			<p class="text-muted-foreground">
				It is shown only once. Put these lines in the daemon's <code>.env</code> on the machine.
			</p>
		</div>
	</header>
	<div class="flex items-start gap-2 rounded-md border bg-background p-3">
		<pre class="min-w-0 flex-1 overflow-x-auto mono whitespace-pre">{env}</pre>
		<CopyButton value={env} label="Copy .env lines" />
	</div>
	<p class="text-muted-foreground">
		Then start it: <code class="mono">pnpm daemon:install</code> (native, systemd) or
		<code class="mono">docker compose -f compose.daemon.yml up -d --build</code>.
	</p>
</section>
