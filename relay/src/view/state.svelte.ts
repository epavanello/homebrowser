import type { ViewPayload } from '#lib/plugin-view/spec.ts';

/** The last tool result the host handed over (set before the panel mounts) */
export const viewState = $state<{ payload: ViewPayload | null }>({ payload: null });
