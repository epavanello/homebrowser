import { passkeyClient } from '@better-auth/passkey/client';
import { createAuthClient } from 'better-auth/svelte';

/** Browser-side Better Auth client, only for WebAuthn passkeys */
export const authClient = createAuthClient({ plugins: [passkeyClient()] });
