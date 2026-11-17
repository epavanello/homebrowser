<script lang="ts">
	import AuthHeading from '#lib/components/app/auth-heading.svelte';
	import { Callout, KeyValueList } from '#lib/components/app/index.ts';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as NativeSelect from '#lib/components/ui/native-select/index.js';
	import { attempt } from '#lib/core/attempt.ts';
	import { answerConsent } from './consent.remote.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let machineId = $state('');
	$effect(() => {
		if (!machineId) machineId = data.machines[0]?.value ?? '';
	});

	/** OAuth redirects leave the app: a full navigation */
	const answer = (accept: boolean) =>
		attempt(
			answerConsent({ oauthQuery: data.oauthQuery, accept, machineId: machineId || null }).then(
				(result) => location.assign(result.url)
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
<div class="mt-4 flex flex-col gap-1.5">
	{#if data.machines.length > 0}
		<label class="text-sm font-medium" for="machine">Start on machine</label>
		<NativeSelect.Root id="machine" bind:value={machineId} class="w-full">
			{#each data.machines as item (item.value)}
				<NativeSelect.Option value={item.value}>{item.label}</NativeSelect.Option>
			{/each}
		</NativeSelect.Root>
		<p class="text-xs text-muted-foreground">
			Its browser, logins and IP are used. The client can switch later with machine_switch.
		</p>
	{:else}
		<Callout
			tone="warning"
			title="No machine yet"
			description="You can allow the client now and add a home browser later in Machines."
		/>
	{/if}
</div>
<Callout
	tone="info"
	title="The name is self-declared"
	description="Clients register themselves: check the address it returns to (claude.ai for Claude)."
/>
<Button class="mt-5 w-full" onclick={() => answer(true)}>Allow access</Button>
<Button variant="ghost" class="mt-2 w-full" onclick={() => answer(false)}>Deny</Button>
