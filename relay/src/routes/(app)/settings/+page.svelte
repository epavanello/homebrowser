<script lang="ts">
	import KeyRound from '@lucide/svelte/icons/key-round';
	import LogOut from '@lucide/svelte/icons/log-out';
	import { goto, invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { authClient } from '#lib/auth-client.ts';
	import {
		Boundary,
		Callout,
		ItemList,
		KeyValueList,
		Page,
		Section
	} from '#lib/components/app/index.ts';
	import { Button } from '#lib/components/ui/button/index.js';
	import { attempt } from '#lib/core/attempt.ts';
	import { signOut } from '#lib/functions/auth.remote.ts';
	import { disconnect, getSettings, removePasskey } from '#lib/functions/settings.remote.ts';

	const welcome = $derived(page.url.searchParams.has('welcome'));
	const needsPasskey = $derived(page.url.searchParams.has('passkey'));

	async function addPasskey() {
		const result = await authClient.passkey.addPasskey({ name: navigator.platform || 'Passkey' });
		if (result?.error) throw new Error(result.error.message ?? 'Could not add the passkey.');
		await getSettings().refresh();
	}

	async function leave() {
		await signOut();
		await invalidateAll();
		await goto(resolve('/(auth)/login'));
	}
</script>

<Page variant="form" title="Settings">
	{#snippet actions()}
		<Button variant="outline" icon={LogOut} onclick={() => attempt(leave())}>Sign out</Button>
	{/snippet}
	<Boundary>
		{@const settings = await getSettings()}
		{#if welcome && settings.admin}
			<Callout
				tone="success"
				title="Your relay is ready"
				description="Add a passkey now: it is how you sign in when a client connects and from your phone. The owner key stays as a recovery. To let friends use this relay, invite them under Users."
			/>
		{:else if welcome}
			<Callout
				tone="success"
				title="Welcome"
				description="Add a passkey now: it is how you sign in, here and when your AI client connects. Then add your first machine."
			/>
		{:else if needsPasskey}
			<Callout
				tone="warning"
				title="Add a new passkey"
				description="You signed in with a one-time link. Add a passkey now, or you will need another link next time."
			/>
		{/if}
		<Section
			title="Passkeys"
			description="Sign in with Face ID, Touch ID, Windows Hello or a security key."
		>
			{#snippet actions()}
				<Button size="sm" icon={KeyRound} onclick={() => attempt(addPasskey(), 'Passkey added')}
					>Add a passkey</Button
				>
			{/snippet}
			<ItemList
				label="Passkeys"
				empty="No passkey yet."
				items={settings.passkeys.map((key) => ({
					id: key.id,
					title: key.name,
					time: key.createdAt,
					action: {
						label: 'Remove',
						run: () => attempt(removePasskey(key.id), 'Passkey removed')
					}
				}))}
			/>
		</Section>

		<Section
			title="Connected clients"
			description="MCP clients you allowed, and the machine each one drives (it changes with machine_switch). Disconnecting stops them at once."
		>
			<ItemList
				label="Connected clients"
				empty="None yet. Add {settings.mcpUrl} as a custom connector in your MCP client."
				items={settings.clients.map((client) => ({
					id: client.clientId,
					title: client.name,
					details: [client.machine ? `on ${client.machine}` : null],
					time: client.connectedAt,
					action: {
						label: 'Disconnect',
						run: () => attempt(disconnect(client.clientId), 'Disconnected')
					}
				}))}
			/>
		</Section>

		<Section title="This relay">
			<KeyValueList
				items={[
					{
						label: settings.admin ? 'Owner' : 'Account',
						value: settings.admin ? settings.email : settings.name
					},
					{ label: 'MCP URL', value: settings.mcpUrl, type: 'mono', copy: true }
				]}
			/>
		</Section>
	</Boundary>
</Page>
