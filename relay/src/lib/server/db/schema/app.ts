import {
	index,
	integer,
	primaryKey,
	sqliteTable,
	text,
	uniqueIndex
} from 'drizzle-orm/sqlite-core';
import { user } from './auth.ts';
import { createdAt, id, json, timestamp, updatedAt } from './columns.ts';

/**
 * One of the user's machines: the browser one daemon runs. Each MCP client works on one
 * machine at a time (`mcpActiveMachine`).
 * The daemon authenticates with the machine token, stored hashed (shown once).
 */
export const machine = sqliteTable(
	'machine',
	{
		id: id(),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		name: text('name').notNull(),
		/** URL and tool identifier, unique per user (`home`, `office`) */
		slug: text('slug').notNull(),
		/** SHA-256 of the daemon token (base64url) */
		tokenHash: text('token_hash').notNull(),
		/** Last 4 characters, to recognise a token without storing it */
		tokenHint: text('token_hint').notNull(),
		createdAt: createdAt(),
		lastConnectedAt: timestamp('last_connected_at'),
		/** Browser version reported by the daemon on its last connection */
		browser: text('browser')
	},
	(table) => [
		uniqueIndex('machine_user_slug_idx').on(table.userId, table.slug),
		uniqueIndex('machine_token_idx').on(table.tokenHash)
	]
);

/**
 * Active machine of one MCP client for one user: chosen on
 * the consent screen, changed only by `machine_switch` after the human confirms, or by the
 * human on the Settings page. Missing row = the user's first machine.
 */
export const mcpActiveMachine = sqliteTable(
	'mcp_active_machine',
	{
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		clientId: text('client_id').notNull(),
		machineId: text('machine_id')
			.notNull()
			.references(() => machine.id, { onDelete: 'cascade' }),
		updatedAt: updatedAt()
	},
	(table) => [primaryKey({ columns: [table.userId, table.clientId] })]
);

export const APPROVAL_STATUSES = [
	'pending',
	'approved',
	'rejected',
	'expired',
	'done',
	'failed'
] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

/**
 * A sensitive action the guard stopped. The action itself stays parked in the daemon under
 * `pendingId`; here only what the owner reviews (summary, reasons, page) and the outcome.
 */
export const approval = sqliteTable(
	'approval',
	{
		id: id(),
		machineId: text('machine_id')
			.notNull()
			.references(() => machine.id, { onDelete: 'cascade' }),
		createdAt: createdAt(),
		expiresAt: timestamp('expires_at').notNull(),
		status: text('status', { enum: APPROVAL_STATUSES }).notNull().default('pending'),
		pendingId: text('pending_id').notNull(),
		summary: text('summary').notNull(),
		reasons: json<string[]>('reasons').notNull(),
		url: text('url').notNull(),
		host: text('host').notNull(),
		/** Why the agent wants it, in its own words (shown as such, untrusted) */
		intent: text('intent'),
		clientName: text('client_name'),
		decidedAt: timestamp('decided_at'),
		/** `chat` (MCP App panel) or `web` (relay site) */
		decidedVia: text('decided_via'),
		/** Outcome note for the agent, never page content */
		outcome: text('outcome')
	},
	(table) => [
		index('approval_machine_status_idx').on(table.machineId, table.status, table.createdAt)
	]
);

export const HANDOFF_STATUSES = ['open', 'done', 'cancelled', 'expired'] as const;
export type HandoffStatus = (typeof HANDOFF_STATUSES)[number];

/** The agent asked the owner to take over (login, captcha, payment) */
export const handoff = sqliteTable(
	'handoff',
	{
		id: id(),
		machineId: text('machine_id')
			.notNull()
			.references(() => machine.id, { onDelete: 'cascade' }),
		createdAt: createdAt(),
		status: text('status', { enum: HANDOFF_STATUSES }).notNull().default('open'),
		reason: text('reason').notNull(),
		clientName: text('client_name'),
		closedAt: timestamp('closed_at'),
		/** What the owner wrote back when handing control back */
		note: text('note')
	},
	(table) => [
		index('handoff_machine_status_idx').on(table.machineId, table.status, table.createdAt)
	]
);

export const ACTIVITY_KINDS = [
	'tool',
	'machine',
	'approval',
	'handoff',
	'daemon',
	'viewer',
	'auth',
	'plugin'
] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

/** Append-only activity log: who did what, never page content or typed text */
export const activity = sqliteTable(
	'activity',
	{
		id: id(),
		at: createdAt('at'),
		/** Owner of the event (activity is per user) */
		userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
		/** Machine name at the time, when the event concerns one */
		machineName: text('machine_name'),
		kind: text('kind', { enum: ACTIVITY_KINDS }).notNull(),
		/** e.g. `browser_click`, `approved`, `connected` */
		action: text('action').notNull(),
		/** Short human-readable line */
		detail: text('detail').notNull().default(''),
		outcome: text('outcome', { enum: ['ok', 'error', 'pending', 'blocked'] })
			.notNull()
			.default('ok'),
		clientName: text('client_name')
	},
	(table) => [index('activity_at_idx').on(table.at)]
);

/**
 * A plugin: a named script (Playwright-style `page` API) the agent runs with `plugin_run`
 * instead of reading pages step by step. Its code and schemas live in `pluginVersion`; this row
 * says which version runs. Agents add versions; only the owner activates one.
 *
 * Community plugins (the repository's `plugins/` folder) are not stored: a row with their name
 * holds the owner's settings and statistics for them (`latestVersion` 0: no versions of their
 * own), or the owner's fork (versions saved under the same name; `activeVersion` null means
 * the community version runs).
 */
export const plugin = sqliteTable(
	'plugin',
	{
		id: id(),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		/** Identifier the agent uses, unique per user (`x.timeline`) */
		name: text('name').notNull(),
		/**
		 * The version `plugin_run` uses; null until the owner activates one (then: the community
		 * version if there is one, else the latest)
		 */
		activeVersion: integer('active_version'),
		/** 0 for a community plugin the owner has no versions of */
		latestVersion: integer('latest_version').notNull(),
		/** Disabled plugins are listed but never run */
		disabled: integer('disabled', { mode: 'boolean' }).notNull().default(false),
		createdAt: createdAt(),
		updatedAt: updatedAt(),
		lastRunAt: timestamp('last_run_at'),
		/** Short outcome of the last run: never its data */
		lastError: text('last_error'),
		runCount: integer('run_count').notNull().default(0),
		failCount: integer('fail_count').notNull().default(0)
	},
	(table) => [uniqueIndex('plugin_user_name_idx').on(table.userId, table.name)]
);

export const PLUGIN_AUTHORS = ['agent', 'owner'] as const;
export type PluginAuthor = (typeof PLUGIN_AUTHORS)[number];

/** One saved version of a plugin: immutable once written */
export const pluginVersion = sqliteTable(
	'plugin_version',
	{
		pluginId: text('plugin_id')
			.notNull()
			.references(() => plugin.id, { onDelete: 'cascade' }),
		version: integer('version').notNull(),
		title: text('title').notNull(),
		description: text('description').notNull(),
		/** Hosts the script may navigate to and record responses from */
		hosts: json<string[]>('hosts').notNull(),
		/** JSON Schema of `input` */
		inputSchema: json<Record<string, unknown>>('input_schema').notNull(),
		/** JSON Schema of the returned value, when declared */
		outputSchema: json<Record<string, unknown> | null>('output_schema'),
		/** How the result is shown (`#lib/plugin-view/spec.ts`), checked against outputSchema */
		view: json<Record<string, unknown> | null>('view'),
		code: text('code').notNull(),
		author: text('author', { enum: PLUGIN_AUTHORS }).notNull(),
		clientName: text('client_name'),
		/** Invented sample data drawn with the view on the plugin page (`{ input?, output }`) */
		example: json<{ input?: Record<string, unknown>; output: unknown } | null>('example'),
		/** What this version started from: `v3`, or `community@2` for a fork */
		basedOn: text('based_on'),
		/** What changed, in the author's words */
		note: text('note'),
		createdAt: createdAt()
	},
	(table) => [primaryKey({ columns: [table.pluginId, table.version] })]
);

/**
 * A link the admin hands someone: redeemed once, before it expires. Without `userId` it creates
 * a new account (an invitation); with it, it signs that existing account in (a sign-in link for
 * a member who lost their passkey). Only the token's hash is stored: the link is shown once.
 */
export const invite = sqliteTable(
	'invite',
	{
		id: id(),
		tokenHash: text('token_hash').notNull(),
		/** Who the link is for, as the admin wrote it (a new account starts with this name) */
		name: text('name').notNull().default(''),
		/** The account a sign-in link opens; null for an invitation */
		userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
		createdBy: text('created_by')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		createdAt: createdAt(),
		expiresAt: timestamp('expires_at').notNull(),
		usedAt: timestamp('used_at'),
		/** The account it created or signed in */
		usedBy: text('used_by').references(() => user.id, { onDelete: 'set null' })
	},
	(table) => [uniqueIndex('invite_token_idx').on(table.tokenHash)]
);
