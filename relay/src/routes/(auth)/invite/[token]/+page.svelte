<script lang="ts">
	import AuthHeading from '#lib/components/app/auth-heading.svelte';
	import { Callout, FormField, RemoteForm } from '#lib/components/app/index.ts';
	import { redeemInvite } from '#lib/functions/auth.remote.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

{#if !data.link}
	<AuthHeading title="This link does not work">
		It was already used, it expired or it was removed. Ask the person who runs this relay for a new
		one.
	</AuthHeading>
{:else if data.link.kind === 'invite'}
	<AuthHeading title="You're invited">
		Join this relay to let your AI agent drive a browser on your own computers. Then add a passkey:
		it is how you sign in.
	</AuthHeading>
	<RemoteForm form={redeemInvite} submitLabel="Create my account" submit="block">
		<input {...redeemInvite.fields.token.as('hidden', data.token)} />
		<FormField
			field={redeemInvite.fields.name}
			type="text"
			label="Your name"
			placeholder={data.link.name || undefined}
			description={data.link.name
				? `Leave it empty to use “${data.link.name}”. Shown to the admin only.`
				: 'Shown to the admin only.'}
			autocomplete="name"
		/>
	</RemoteForm>
{:else}
	<AuthHeading title="Sign in, {data.link.name}">
		A one-time link from the admin. Add a new passkey right after.
	</AuthHeading>
	<RemoteForm form={redeemInvite} submitLabel="Sign in" submit="block">
		<input {...redeemInvite.fields.token.as('hidden', data.token)} />
	</RemoteForm>
{/if}

{#if data.link}
	<Callout
		title="Keep this link to yourself"
		description="It works once. Each account sees only its own machines, plugins and activity."
	/>
{/if}
