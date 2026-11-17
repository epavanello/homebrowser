import { describe, expect, test } from 'vitest';
import { elicitationModes, readSwitchConfirmation, SWITCH_INPUT_KEY } from './elicitation.ts';

describe('elicitation modes (2026-07-28 envelope)', () => {
	test('no capability: no elicitation, the link fallback is used', () => {
		expect(elicitationModes(undefined)).toEqual({ form: false, url: false });
		expect(elicitationModes({})).toEqual({ form: false, url: false });
	});
	test('a bare elicitation object means form', () => {
		expect(elicitationModes({ elicitation: {} })).toEqual({ form: true, url: false });
	});
	test('declared modes are taken as declared', () => {
		expect(elicitationModes({ elicitation: { url: {} } })).toEqual({ form: false, url: true });
	});
});

describe('switch confirmation', () => {
	test('no answer leaves the switch pending', () => {
		expect(readSwitchConfirmation(undefined)).toBeUndefined();
	});
	test('declining the dialog refuses the switch', () => {
		const responses = { [SWITCH_INPUT_KEY]: { action: 'decline' } };
		expect(readSwitchConfirmation(responses)).toBe(false);
	});
});
