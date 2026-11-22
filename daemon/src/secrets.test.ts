import assert from 'node:assert/strict';
import { test } from 'node:test';
import { REDACTED, redact } from './secrets.ts';

test('secrets are removed wherever they appear', () => {
	const view = '[textbox "Password" = "hunter2-long" e7]\nYou typed hunter2-long again';
	assert.equal(
		redact(view, ['hunter2-long']),
		`[textbox "Password" = "${REDACTED}" e7]\nYou typed ${REDACTED} again`
	);
});

test('the longest secret wins when one contains another', () => {
	assert.equal(redact('card 4111111111111111', ['4111', '4111111111111111']), `card ${REDACTED}`);
});

test('secrets are removed in the escaped form JSON quotes them in', () => {
	const secret = 'pa"ss\\word: x';
	const json = `{"password":${JSON.stringify(secret)}}`;
	assert.equal(redact(json, [secret]), `{"password":"${REDACTED}"}`);
});
