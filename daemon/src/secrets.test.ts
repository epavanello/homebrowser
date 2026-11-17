import assert from 'node:assert/strict';
import { test } from 'node:test';
import { REDACTED, redact } from './secrets.ts';

test('secrets are removed wherever they appear', () => {
	const snapshot = '- textbox "Password" [ref=e7]: hunter2-long\n- text: hunter2-long again';
	assert.equal(
		redact(snapshot, ['hunter2-long']),
		`- textbox "Password" [ref=e7]: ${REDACTED}\n- text: ${REDACTED} again`
	);
});

test('the longest secret wins when one contains another', () => {
	assert.equal(redact('card 4111111111111111', ['4111', '4111111111111111']), `card ${REDACTED}`);
});
