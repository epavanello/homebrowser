import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeFrame, encodeFrame } from './index.ts';

test('frames round-trip header and JPEG bytes', () => {
	const jpeg = new Uint8Array([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9]);
	const header = { tabId: 't1', seq: 7, width: 1280, height: 800 };
	const decoded = decodeFrame(encodeFrame(header, jpeg));
	assert.deepEqual(decoded.header, header);
	assert.deepEqual([...decoded.jpeg], [...jpeg]);
});

test('frames with an oversized header are refused', () => {
	const bad = new Uint8Array(8);
	new DataView(bad.buffer).setUint32(0, 1_000_000);
	assert.throws(() => decodeFrame(bad), /Malformed/);
});
