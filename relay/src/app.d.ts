import type { ErrorCode } from '#lib/core/errors.ts';
import type { AuthSession } from '#lib/server/auth.ts';

declare global {
	namespace App {
		interface Error {
			code: ErrorCode;
			message: string;
			id?: string;
		}
		interface Locals {
			/** Cookie session user; always null on `/mcp` (bearer tokens only) */
			user: AuthSession['user'] | null;
			session: AuthSession['session'] | null;
		}
	}
}

declare module '*.html?raw' {
	const content: string;
	export default content;
}

export {};
