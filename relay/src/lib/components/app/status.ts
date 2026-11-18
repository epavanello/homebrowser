/**
 * Semantic tones shared by every status-like display. Pages pass raw domain values
 * (`approved`, `offline`, …); the mapping to colors lives here, once.
 */
export type Tone = 'success' | 'pending' | 'error' | 'neutral';

const TONES: Record<string, Tone> = {
	// approvals
	pending: 'pending',
	approved: 'success',
	rejected: 'error',
	failed: 'error',
	expired: 'neutral',
	cancelled: 'neutral',
	// handoffs
	open: 'pending',
	done: 'success',
	// machines
	online: 'success',
	offline: 'error',
	// plugins
	active: 'success',
	draft: 'pending',
	review: 'pending',
	disabled: 'neutral',
	// activity outcomes
	ok: 'success',
	error: 'error',
	blocked: 'error'
};

export const toneFor = (status: string): Tone => TONES[status] ?? 'neutral';

/** `pending_auth` → `Pending auth` */
export const humanize = (value: string) => {
	const text = value.replace(/[_.-]+/g, ' ').trim();
	return text.charAt(0).toUpperCase() + text.slice(1);
};
