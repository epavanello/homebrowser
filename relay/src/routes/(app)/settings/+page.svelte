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
		KeyValueList,
		Page,
		RelativeTime,
		Section
	} from '#lib/components/app/index.ts';
	import { Button } from '#lib/components/ui/button/index.js';
	import { attempt } from '#lib/core/attempt.ts';
	import { signOut } from '#lib/functions/auth.remote.ts';
	import {
		disconnect,
		getSettings,
		removePasskey,
		setClientMachine
	} from '#lib/functions/settings.remote.ts';
	import * as NativeSelect from '#lib/components/ui/native-select/index.js';

	const welcome = $derived(page.url.searchParams.has('welcome'));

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
	{#if welcome}
		<Callout
			tone="success"
			title="Your relay is ready"
			description="Add a passkey now: it is how you sign in from Claude's connector prompt and from your phone. The owner key stays as a recovery."
		/>
	{/if}
	<Boundary>
		{@const settings = await getSettings()}
		<Section
			title="Passkeys"
			description="Sign in with Face ID, Touch ID, Windows Hello or a security key."
		>
			{#snippet actions()}
				<Button size="sm" icon={KeyRound} onclick={() => attempt(addPasskey(), 'Passkey added')}
					>Add a passkey</Button
				>
			{/snippet}
			{#if settings.passkeys.length === 0}
				<p class="text-sm text-muted-foreground">No passkey yet.</p>
			{:else}
				<ul class="divide-y text-sm">
					{#each settings.passkeys as key (key.id)}
						<li class="flex items-center gap-3 py-2">
							<span class="flex-1 font-medium">{key.name}</span>
							<span class="text-xs text-muted-foreground"
								><RelativeTime value={key.createdAt} /></span
							>
							<Button
								variant="ghost"
								size="sm"
								onclick={() => attempt(removePasskey(key.id), 'Passkey removed')}>Remove</Button
							>
						</li>
					{/each}
				</ul>
			{/if}
		</Section>

		<Section
			title="Connected clients"
			description="MCP clients you allowed, and the machine each one drives. Disconnecting stops them at once."
		>
			{#if settings.clients.length === 0}
				<p class="text-sm text-muted-foreground">
					None yet. Add {settings.mcpUrl} as a custom connector in Claude.
				</p>
			{:else}
				<ul class="divide-y text-sm">
					{#each settings.clients as client (client.clientId)}
						<li class="flex flex-wrap items-center gap-3 py-2">
							<span class="min-w-32 flex-1 font-medium">{client.name}</span>
							{#if settings.machines.length > 0}
								<NativeSelect.Root
									aria-label="Machine used by {client.name}"
									value={client.machineId ?? ''}
									onchange={(event) =>
										attempt(
											setClientMachine({
												clientId: client.clientId,
												clientName: client.name,
												machineId: event.currentTarget.value
											}),
											'Machine changed'
										)}
								>
									{#each settings.machines as item (item.value)}
										<NativeSelect.Option value={item.value}>{item.label}</NativeSelect.Option>
									{/each}
								</NativeSelect.Root>
							{/if}
							<span class="text-xs text-muted-foreground"
								><RelativeTime value={client.connectedAt} /></span
							>
							<Button
								variant="ghost"
								size="sm"
								onclick={() => attempt(disconnect(client.clientId), 'Disconnected')}
							>
								Disconnect
							</Button>
						</li>
					{/each}
				</ul>
			{/if}
		</Section>

		<Section title="This relay">
			<KeyValueList
				items={[
					{ label: 'Owner', value: settings.email },
					{ label: 'MCP URL', value: settings.mcpUrl, type: 'mono', copy: true }
				]}
			/>
		</Section>
	</Boundary>
</Page>
