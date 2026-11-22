/**
 * Tool input schemas shared by the browser tools. Some clients keep an older copy of a tool's
 * schema and send a number as a string ("2"): numeric strings are accepted where a number is
 * expected, and "true"/"false" where a boolean is, while the published JSON Schema keeps the
 * real type.
 */
import { z } from 'zod';

/** A chunk number of the page view: 1, 2, 3… (also "2") */
export const chunkNumber = z.preprocess(
	(value) => (typeof value === 'string' && /^\s*\d+\s*$/.test(value) ? Number(value) : value),
	z.number().int().min(1).max(1000)
);

/** A flag: true / false (also "true" / "false") */
export const flag = z.preprocess(
	(value) =>
		typeof value === 'string' && /^\s*(true|false)\s*$/i.test(value)
			? value.trim().toLowerCase() === 'true'
			: value,
	z.boolean()
);
