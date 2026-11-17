/**
 * In-memory fixed-window rate limiter. One relay process serves one owner: no shared store is
 * needed, and a restart forgetting the counters is harmless.
 */
const windows = new Map<string, { start: number; count: number }>();

export function checkRateLimit(
	key: string,
	limit: number,
	windowMs: number
): { allowed: boolean; retryAfterMs: number } {
	const now = Date.now();
	const current = windows.get(key);
	if (!current || now - current.start >= windowMs) {
		windows.set(key, { start: now, count: 1 });
		if (windows.size > 10_000) {
			for (const [k, w] of windows) if (now - w.start >= windowMs) windows.delete(k);
		}
		return { allowed: true, retryAfterMs: 0 };
	}
	current.count++;
	return current.count <= limit
		? { allowed: true, retryAfterMs: 0 }
		: { allowed: false, retryAfterMs: windowMs - (now - current.start) };
}

/** Whether `key` is over its limit, without counting this call (count failures with `checkRateLimit`) */
export function peekRateLimit(
	key: string,
	limit: number,
	windowMs: number
): { allowed: boolean; retryAfterMs: number } {
	const current = windows.get(key);
	const now = Date.now();
	if (!current || now - current.start >= windowMs || current.count < limit) {
		return { allowed: true, retryAfterMs: 0 };
	}
	return { allowed: false, retryAfterMs: windowMs - (now - current.start) };
}
