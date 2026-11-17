<script lang="ts">
	import AuthHeading from '#lib/components/app/auth-heading.svelte';
	import { Callout, KeyValueList } from '#lib/components/app/index.ts';
	import { Button } from '#lib/components/ui/button/index.js';
	import { attempt } from '#lib/core/attempt.ts';
	import { answerConsent } from './consent.remote.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	/** OAuth redirects leave the app: a full navigation */
	const answer = (accept: boolean) =>
		attempt(
			answerConsent({ oauthQuery: data.oauthQuery, accept }).then((result) =>
				location.assign(result.url)
			)
		);
</script>

<AuthHeading title="Connect {data.client.name}">
	This MCP client asks to use your home browser. Allow it only if you started this connection.
</AuthHeading>
<KeyValueList
	items={[
		{ label: 'Client', value: data.client.name },
		{ label: 'Returns to', value: data.returnsTo, type: 'mono' },
		{ label: 'Access', value: data.access, type: 'list' }
	]}
/>
<div class="mt-4"></div>
<Callout
	tone="info"
	title="The name is self-declared"
	description="Clients register themselves: check the address it returns to (claude.ai for Claude)."
/>
<Button class="mt-5 w-full" onclick={() => answer(true)}>Allow access</Button>
<Button variant="ghost" class="mt-2 w-full" onclick={() => answer(false)}>Deny</Button>
