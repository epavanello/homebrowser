import { bus } from '#lib/server/hub/core.ts';

/**
 * Resolves on the next change worth re-rendering (approvals, handoffs, daemon status of any
 * machine) or after `timeoutMs`, for `query.live` generators.
 */
export function nextChange(timeoutMs = 10_000): Promise<void> {
	return new Promise((resolve) => {
		const timer = setTimeout(done, timeoutMs);
		bus.on('changed', done);
		bus.on('status', done);
		function done() {
			clearTimeout(timer);
			bus.off('changed', done);
			bus.off('status', done);
			resolve();
		}
	});
}
