import { sql } from 'drizzle-orm';
import { customType, integer, text } from 'drizzle-orm/sqlite-core';

/** Random UUID primary key, generated in the app so ids are known before the insert */
export const id = () =>
	text('id')
		.primaryKey()
		.$defaultFn(() => crypto.randomUUID());

/** Millisecond timestamps, same storage as the Better Auth tables */
export const timestamp = (name: string) => integer(name, { mode: 'timestamp_ms' });

/** Insert time; pass a name for other "set once at insert" instants (`started_at`, …) */
export const createdAt = (name = 'created_at') =>
	timestamp(name)
		.notNull()
		.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`);

export const updatedAt = () =>
	timestamp('updated_at')
		.notNull()
		.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
		.$onUpdate(() => new Date());

/** JSON stored as text; `T` documents the shape, nothing validates it on read */
export const json = <T>(name: string) =>
	customType<{ data: T; driverData: string }>({
		dataType: () => 'text',
		toDriver: (value) => JSON.stringify(value),
		fromDriver: (value) => JSON.parse(value) as T
	})(name);
