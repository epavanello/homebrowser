<script lang="ts">
	import Link from '@lucide/svelte/icons/link';
	import CopyButton from './copy-button.svelte';

	/**
	 * An invitation or sign-in link, shown once (only its hash is kept): copy it and send it to
	 * the person yourself.
	 */
	type Props = { kind: 'invite' | 'sign-in'; name: string; url: string; expiresAt: Date };
	let { kind, name, url, expiresAt }: Props = $props();

	const until = $derived(
		expiresAt.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
	);
</script>

<section
	class="flex flex-col gap-3 rounded-lg border border-success/40 bg-success/5 p-4 text-sm"
	data-slot="link-reveal"
>
	<header class="flex items-start gap-2">
		<Link class="mt-0.5 size-4 shrink-0 text-success" />
		<div class="flex flex-col gap-0.5">
			<p class="font-medium">
				{kind === 'invite' ? 'Invitation' : 'Sign-in link'}{name ? ` for ${name}` : ''}: copy it now
			</p>
			<p class="text-muted-foreground">
				It is shown only once and works once, until {until}. Send it privately: whoever opens it
				{kind === 'invite' ? 'gets an account' : `signs in as ${name}`}.
			</p>
		</div>
	</header>
	<div class="flex items-center gap-2 rounded-md border bg-background p-3">
		<code class="min-w-0 flex-1 truncate mono">{url}</code>
		<CopyButton value={url} label="Copy link" />
	</div>
</section>
