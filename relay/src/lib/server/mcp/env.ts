/**
 * Per-call environment of a tool, resolved from the SDK's `ServerContext` (Toolkien's
 * `ToolEnv`): who calls, which protocol era, what elicitation the client declared, and the
 * HMAC-sealed `requestState` of a previous `input_required` round.
 */
import {
	CLIENT_CAPABILITIES_META_KEY,
	createRequestStateCodec,
	type ServerContext
} from '@modelcontextprotocol/server';
import {
	elicitationModes,
	NO_ELICITATION,
	type ElicitationModes,
	type RequestStatePayload
} from './elicitation.ts';
import type { McpRequestContext } from './endpoint.ts';
import { SWITCH_REQUEST_TTL_MS } from './switch.ts';

export type ToolEnv = {
	request: McpRequestContext;
	era: 'legacy' | 'modern';
	elicitation: ElicitationModes;
	inputResponses: Record<string, unknown> | undefined;
	requestState: RequestStatePayload | undefined;
	mintState: (payload: RequestStatePayload) => Promise<string>;
};

export function createEnv(options: {
	era: 'legacy' | 'modern';
	request: McpRequestContext;
	stateKey: Uint8Array;
}) {
	const { era, request } = options;
	// State is bound to this user and client: a state minted for someone else is refused
	const codec = createRequestStateCodec<RequestStatePayload>({
		key: options.stateKey,
		ttlSeconds: SWITCH_REQUEST_TTL_MS / 1000,
		bind: (ctx) => `${ctx.mcpReq.method}\0${request.userId}\0${request.clientId}`
	});
	const resolve = (raw: unknown): ToolEnv => {
		const ctx = raw as ServerContext;
		const envelope = ctx.mcpReq.envelope as Record<string, unknown> | undefined;
		return {
			request,
			era,
			elicitation:
				era === 'modern'
					? elicitationModes(envelope?.[CLIENT_CAPABILITIES_META_KEY])
					: NO_ELICITATION,
			inputResponses: ctx.mcpReq.inputResponses,
			requestState: ctx.mcpReq.requestState<RequestStatePayload>(),
			mintState: (payload) => codec.mint(payload, ctx)
		};
	};
	return { codec, resolve };
}
