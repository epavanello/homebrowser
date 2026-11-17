import type { ErrorCode, RpcError } from 'protocol';

/** An error with a code and a message the agent can act on (sent back over the RPC) */
export class RpcFailure extends Error {
	readonly code: ErrorCode;
	constructor(code: ErrorCode, message: string) {
		super(message);
		this.code = code;
	}
}

/** Any thrown value → RPC error. Playwright errors keep their first line only (no call logs). */
export function toRpcError(cause: unknown): RpcError {
	if (cause instanceof RpcFailure) return { code: cause.code, message: cause.message };
	if (cause instanceof Error) {
		const first = cause.message.split('\n')[0]!.slice(0, 300);
		if (cause.name === 'TimeoutError' || /Timeout \d+ms exceeded/.test(first)) {
			return { code: 'TIMEOUT', message: first };
		}
		if (/net::ERR_|NS_ERROR_/.test(first)) return { code: 'NAVIGATION', message: first };
		return { code: 'BROWSER', message: first };
	}
	return { code: 'BROWSER', message: 'Unknown error' };
}
