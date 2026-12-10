<script lang="ts">
	import KeyRound from '@lucide/svelte/icons/key-round';
	import { brand } from '#lib/brand.ts';
	import CodeBlock from './code-block.svelte';
	import CopyButton from './copy-button.svelte';
	import Disclosure from './disclosure.svelte';

	/**
	 * A machine's daemon token, shown once (creation, rotation): the `.env` lines with it, and
	 * the whole setup of a machine that has never run the daemon, natively or in Docker, so
	 * someone invited to the relay can start from nothing.
	 */
	type Props = { name: string; token: string; relayUrl: string };
	let { name, token, relayUrl }: Props = $props();

	const env = $derived(`RELAY_URL=${relayUrl}\nDAEMON_TOKEN=${token}`);
	const clone = `git clone ${brand.repository} homebrowser && cd homebrowser`;
	const native = $derived(
		[
			clone,
			'pnpm install',
			`cat > daemon/.env <<'EOF'\nDAEMON_MODE=native\n${env}\nEOF`,
			'pnpm daemon:install   # starts the service (systemd on Linux, launchd on macOS)',
			"pnpm daemon:login     # optional: sign in to your sites in the daemon's Chrome"
		].join('\n')
	);
	/** The published image with the same limits as `compose.daemon.yml`; nothing to clone */
	const run = [
		'docker run -d --name homebrowser-daemon --restart unless-stopped --env-file daemon.env \\',
		'  -v homebrowser-data:/data --shm-size 1g --memory 2g --pids-limit 1024 \\',
		'  --cap-drop ALL --security-opt no-new-privileges \\',
		`  ${brand.daemonImage}`
	].join('\n');
	const docker = $derived(
		[
			'mkdir -p ~/homebrowser && cd ~/homebrowser',
			`cat > daemon.env <<'EOF'\n${env}\nEOF`,
			run
		].join('\n')
	);
	const update = `cd ~/homebrowser && docker pull ${brand.daemonImage} && docker rm -f homebrowser-daemon\n${run}`;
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
				It is shown only once. If the daemon already runs on the machine, replace these two lines in
				its <code>.env</code> and restart it (<code class="mono">pnpm daemon:install</code>, or the
				Docker update below).
			</p>
		</div>
	</header>
	<div class="flex items-start gap-2 rounded-md border bg-background p-3">
		<pre class="min-w-0 flex-1 overflow-x-auto mono whitespace-pre">{env}</pre>
		<CopyButton value={env} label="Copy .env lines" />
	</div>
	<Disclosure title="New machine: Docker" description="Linux, nothing to install but Docker">
		<p class="text-muted-foreground">
			Runs the published image (~1.2 GB download). In a terminal on the machine:
		</p>
		<CodeBlock code={docker} size="auto" label="Docker setup" />
		<p class="text-muted-foreground">To update it later (your logins stay in the volume):</p>
		<CodeBlock code={update} size="auto" label="Docker update" />
	</Disclosure>
	<Disclosure
		title="New machine: native"
		description="Linux or macOS, lighter, needs Node and Chrome"
	>
		<p class="text-muted-foreground">
			Needs Node 24+, pnpm, git and Google Chrome or Chromium; on Linux also Xvfb (<code
				class="mono">sudo apt install xvfb</code
			>). In a terminal on the machine:
		</p>
		<CodeBlock code={native} size="auto" label="Native setup" />
	</Disclosure>
	<p class="text-muted-foreground">
		The machine shows as online here within a few seconds. Details:
		<a
			class="text-primary underline-offset-4 hover:underline"
			href="{brand.repository}/blob/main/docs/deploy.md#2-machines-and-daemons"
			target="_blank"
			rel="noreferrer">setup guide</a
		>.
	</p>
</section>
