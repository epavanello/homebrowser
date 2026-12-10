<script lang="ts">
	import KeyRound from '@lucide/svelte/icons/key-round';
	import { goto } from '$app/navigation';
	import AuthHeading from '#lib/components/app/auth-heading.svelte';
	import { Disclosure, FormField, RemoteForm } from '#lib/components/app/index.ts';
	import { Button } from '#lib/components/ui/button/index.js';
	import { authClient } from '#lib/auth-client.ts';
	import { ownerKeySignIn } from '#lib/functions/auth.remote.ts';
	import { toast } from 'svelte-sonner';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	async function signInWithPasskey() {
		const { error } = await authClient.signIn.passkey();
		if (error) toast.error(error.message ?? 'Passkey sign-in failed.');
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- validated same-origin path
		else await goto(data.redirectTo, { invalidateAll: true });
	}
</script>

<AuthHeading title="Sign in"
	>With the passkey you added to this relay. Lost it? Ask the admin for a sign-in link.</AuthHeading
>
<Button icon={KeyRound} onclick={signInWithPasskey}>Sign in with a passkey</Button>
<Disclosure title="Admin without a passkey here? Use the owner key">
	<RemoteForm form={ownerKeySignIn} submitLabel="Sign in with the owner key" submit="block">
		<input {...ownerKeySignIn.fields.redirectTo.as('hidden', data.redirectTo)} />
		<FormField
			field={ownerKeySignIn.fields.key}
			type="password"
			label="Owner key"
			description="The SETUP_TOKEN of the relay. Add a passkey afterwards in Settings."
			autocomplete="current-password"
		/>
	</RemoteForm>
</Disclosure>
