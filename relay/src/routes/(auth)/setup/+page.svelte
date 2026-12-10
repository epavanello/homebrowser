<script lang="ts">
	import AuthHeading from '#lib/components/app/auth-heading.svelte';
	import { Callout, FormField, RemoteForm } from '#lib/components/app/index.ts';
	import { ownerKeySignIn } from '#lib/functions/auth.remote.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<AuthHeading title="Set up your relay">
	Create the owner account with the owner key, then add a passkey for everyday sign-in. You can
	invite others later.
</AuthHeading>
{#if data.ownerKeyConfigured}
	<RemoteForm form={ownerKeySignIn} submitLabel="Create the owner account" submit="block">
		<input {...ownerKeySignIn.fields.redirectTo.as('hidden', '/settings?welcome=1')} />
		<FormField
			field={ownerKeySignIn.fields.key}
			type="password"
			label="Owner key"
			description="The SETUP_TOKEN you set on the relay (Coolify environment)."
			autocomplete="off"
		/>
	</RemoteForm>
{:else}
	<Callout
		tone="danger"
		title="SETUP_TOKEN is not set"
		description="Set SETUP_TOKEN (at least 16 characters, e.g. openssl rand -base64 24) in the relay environment and restart it."
	/>
{/if}
