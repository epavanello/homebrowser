import { bus, daemon } from '#lib/server/hub/core.ts';

/**
 * Resolves on the next change worth re-rendering (approvals, handoffs, daemon status) or after
 * `timeoutMs`, for `query.live` generators.
 */
export function nextChange(timeoutMs = 10_000): Promise<void> {
	return new Promise((resolve) => {
		const off = daemon.onStatus(() => done());
		const timer = setTimeout(done, timeoutMs);
		bus.on('changed', done);
		function done() {
			clearTimeout(timer);
			off();
			bus.off('changed', done);
			resolve();
		}
	});
}
