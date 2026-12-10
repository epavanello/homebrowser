<script lang="ts">
	import UserPlus from '@lucide/svelte/icons/user-plus';
	import {
		Boundary,
		ConfirmDialog,
		FormField,
		ItemList,
		LinkReveal,
		Page,
		RemoteForm,
		Section
	} from '#lib/components/app/index.ts';
	import { Button } from '#lib/components/ui/button/index.js';
	import { attempt } from '#lib/core/attempt.ts';
	import {
		createInvite,
		createSignInLink,
		getPeople,
		removeMember,
		revokeInvite
	} from '#lib/functions/users.remote.ts';

	type Shown = { kind: 'invite' | 'sign-in'; name: string; url: string; expiresAt: Date };

	let inviting = $state(false);
	let shown = $state<Shown | null>(null);
	let removing = $state<{ id: string; name: string } | null>(null);
	let confirmOpen = $state(false);

	async function signInLink(id: string) {
		const link = await createSignInLink(id);
		shown = { kind: 'sign-in', ...link };
	}
</script>

<Page
	variant="form"
	title="Users"
	description="Who can use this relay. Each person signs in with their own passkey and sees only their own machines, plugins and activity."
>
	{#snippet actions()}
		<Button icon={UserPlus} onclick={() => ((inviting = true), (shown = null))}>Invite</Button>
	{/snippet}
	<Boundary>
		{@const data = await getPeople()}
		{#if shown}
			<LinkReveal {...shown} />
		{:else if inviting}
			<Section
				title="Invite someone"
				description="You get a link that creates one account, valid for 7 days. Send it to them yourself: no email is sent."
			>
				<RemoteForm
					form={createInvite}
					submitLabel="Create the link"
					reset
					onSuccess={(result) => {
						if (result) shown = { kind: 'invite', ...result };
						inviting = false;
					}}
				>
					<FormField
						field={createInvite.fields.name}
						type="text"
						label="Their name (optional)"
						description="Suggested to them when they open the link."
					/>
				</RemoteForm>
			</Section>
		{/if}

		<Section title="People">
			<ItemList
				label="People"
				empty="Nobody yet."
				items={data.people.map((person) => ({
					id: person.id,
					title: person.name,
					time: person.createdAt,
					details: [
						person.role === 'admin' ? 'admin' : 'member',
						person.machines === 1 ? '1 machine' : `${person.machines} machines`
					],
					...(person.role === 'admin'
						? {}
						: {
								secondary: {
									label: 'Sign-in link',
									run: () => attempt(signInLink(person.id))
								},
								action: {
									label: 'Remove',
									run: () => {
										removing = { id: person.id, name: person.name };
										confirmOpen = true;
									}
								}
							})
				}))}
			/>
		</Section>

		<Section
			title="Open links"
			description="Invitations and sign-in links not used yet. Remove one to make it stop working."
		>
			<ItemList
				label="Open links"
				empty="No open link."
				items={data.links.map((link) => ({
					id: link.id,
					title:
						link.kind === 'invite'
							? `Invitation${link.name ? ` for ${link.name}` : ''}`
							: `Sign-in link for ${link.name}`,
					time: link.createdAt,
					details: [`expires ${link.expiresAt.toLocaleDateString()}`],
					action: { label: 'Remove', run: () => attempt(revokeInvite(link.id), 'Link removed') }
				}))}
			/>
		</Section>
	</Boundary>
</Page>

<ConfirmDialog
	bind:open={confirmOpen}
	title="Remove {removing?.name ?? 'this person'}?"
	description="Their account, machines, plugins and activity are deleted, their daemons are disconnected and their AI clients stop working. This cannot be undone."
	confirmLabel="Remove"
	onConfirm={() => attempt(removeMember(removing!.id), 'Removed')}
/>
