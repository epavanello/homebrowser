<script lang="ts">
	import Monitor from '@lucide/svelte/icons/monitor';
	import RotateCcwKey from '@lucide/svelte/icons/rotate-ccw-key';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import {
		Boundary,
		ConfirmDialog,
		KeyValueList,
		Page,
		Section,
		StatusBadge,
		TokenReveal
	} from '#lib/components/app/index.ts';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { attempt } from '#lib/core/attempt.ts';
	import {
		deleteMachine,
		renameMachine,
		rotateMachineToken,
		watchMachine
	} from '#lib/functions/machines.remote.ts';

	const slug = $derived(page.params.machine!);
	let token = $state<string | null>(null);
	let confirmRotate = $state(false);
	let confirmDelete = $state(false);
	let newName = $state('');

	const rotate = (id: string) =>
		attempt(
			rotateMachineToken(id).then((result) => (token = result.token)),
			'New token created'
		);
	const remove = (id: string) =>
		attempt(
			deleteMachine(id).then(() => goto(resolve('/(app)/machines'))),
			'Machine deleted'
		);
	const rename = (id: string) =>
		attempt(
			renameMachine({ id, name: newName }).then((result) =>
				goto(resolve('/(app)/m/[machine]', { machine: result.slug }), { replaceState: true })
			),
			'Renamed'
		);
</script>

<Boundary>
	{@const machine = await watchMachine(slug)}
	<Page
		variant="detail"
		title={machine.name}
		description="One home browser: its daemon dials out to this relay with the machine token."
		back={{ href: resolve('/(app)/machines'), label: 'Machines' }}
	>
		{#snippet meta()}<StatusBadge status={machine.online ? 'online' : 'offline'} />{/snippet}
		{#snippet actions()}
			{#if machine.online}
				<Button href={resolve('/(app)/m/[machine]/live', { machine: machine.slug })} icon={Monitor}
					>Open live view</Button
				>
			{/if}
		{/snippet}
		{#if token}<TokenReveal name={machine.name} {token} relayUrl={machine.relayUrl} />{/if}

		<Section title="Status">
			<KeyValueList
				items={[
					{ label: 'Identifier', value: machine.slug, type: 'mono' },
					{ label: 'Browser', value: machine.browser },
					{ label: 'Connected', value: machine.connectedAt, type: 'datetime' },
					{ label: 'Last seen', value: machine.lastConnectedAt, type: 'datetime' },
					{
						label: 'Open tabs',
						value: machine.tabs.map((tab) => tab.title || tab.url),
						type: 'list'
					},
					{ label: 'Watching now', value: String(machine.viewers) },
					{ label: 'Token', value: `hb_…${machine.tokenHint}`, type: 'mono' }
				]}
			/>
		</Section>

		<Section
			title="Daemon setup"
			description="On the machine, in the homebrowser folder: a .env with these lines."
		>
			<KeyValueList
				items={[
					{ label: 'RELAY_URL', value: machine.relayUrl, type: 'mono', copy: true },
					{ label: 'DAEMON_TOKEN', value: 'shown once when created or rotated' }
				]}
			/>
			<div class="mt-3">
				<Button
					variant="outline"
					size="sm"
					icon={RotateCcwKey}
					onclick={() => (confirmRotate = true)}
				>
					New token
				</Button>
			</div>
		</Section>

		<Section title="Name">
			<form class="flex gap-2" onsubmit={(event) => (event.preventDefault(), rename(machine.id))}>
				<Input bind:value={newName} placeholder={machine.name} maxlength={60} class="max-w-sm" />
				<Button type="submit" variant="outline" disabled={!newName.trim()}>Rename</Button>
			</form>
		</Section>

		<Section
			title="Delete"
			tone="danger"
			description="Disconnects its daemon and forgets its approvals and handoffs. The browser profile on the machine is not touched."
		>
			<div>
				<Button
					variant="destructive"
					size="sm"
					icon={Trash2}
					onclick={() => (confirmDelete = true)}
				>
					Delete {machine.name}
				</Button>
			</div>
		</Section>

		<ConfirmDialog
			bind:open={confirmRotate}
			title="Create a new token?"
			description="The current token stops working and its daemon disconnects until you put the new one in its .env."
			confirmLabel="New token"
			variant="default"
			onConfirm={() => rotate(machine.id)}
		/>
		<ConfirmDialog
			bind:open={confirmDelete}
			title="Delete {machine.name}?"
			description="MCP clients using it fall back to your first other machine."
			confirmLabel="Delete"
			onConfirm={() => remove(machine.id)}
		/>
	</Page>
</Boundary>
