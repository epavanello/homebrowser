/**
 * Human-in-the-loop plumbing for `machine_switch`, from Toolkien's workspace switch:
 *
 * - 2026-07-28 clients get elicitation through `input_required` results: a form when they
 *   declared `elicitation.form` (or a bare `elicitation: {}`), else a URL to the relay's
 *   confirmation page when they declared `elicitation.url`. The client retries the same call
 *   with the answer and our HMAC-sealed `requestState`, bound to the user and client.
 * - Everyone else (2025-era clients, served statelessly) gets the out-of-band fallback: a link
 *   to `/consent?switch=<id>` and a pending status.
 *
 * Answers only ever come from the client UI shown to the human or from the relay page.
 */
import { inputRequired, inputResponse, type InputRequest } from '@modelcontextprotocol/server';

export type RequestStatePayload =
	{ kind: 'switch_form'; toMachineId: string } | { kind: 'switch_url'; requestId: string };

export type ElicitationModes = { form: boolean; url: boolean };

export const NO_ELICITATION: ElicitationModes = { form: false, url: false };

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/** Modes declared in a 2026-07-28 envelope; a bare `elicitation: {}` means form */
export function elicitationModes(clientCapabilities: unknown): ElicitationModes {
	if (!isObject(clientCapabilities)) return NO_ELICITATION;
	const declared = clientCapabilities.elicitation;
	if (!isObject(declared)) return NO_ELICITATION;
	const hasForm = isObject(declared.form);
	const hasUrl = isObject(declared.url);
	return { form: hasForm || (!hasForm && !hasUrl), url: hasUrl };
}

export const SWITCH_INPUT_KEY = 'confirm_switch';

export function switchMessage(input: {
	clientName: string | null;
	from: { name: string } | null;
	to: { name: string };
}): string {
	const client = input.clientName ?? 'This MCP client';
	return [
		`${client} asks to switch the home browser it uses.`,
		``,
		`From: ${input.from?.name ?? '(none)'}`,
		`To: ${input.to.name}`,
		``,
		`Pages, clicks and typing from this client will then happen in the browser of "${input.to.name}", with its logins.`
	].join('\n');
}

export function switchElicitation(message: string, toName: string): InputRequest {
	return inputRequired.elicit({
		message,
		requestedSchema: {
			type: 'object',
			properties: {
				confirm: { type: 'boolean', title: `Switch to ${toName}`, default: false }
			},
			required: ['confirm']
		}
	});
}

/** `true` confirmed, `false` refused, `undefined` no usable answer */
export function readSwitchConfirmation(
	responses: Record<string, unknown> | undefined
): boolean | undefined {
	const answer = inputResponse(responses, SWITCH_INPUT_KEY);
	if (answer.kind !== 'elicit') return undefined;
	if (answer.action === 'decline') return false;
	if (answer.action !== 'accept') return undefined;
	return answer.content?.confirm === true;
}
