import { index, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { user } from './auth.ts';
import { createdAt, id, json, timestamp, updatedAt } from './columns.ts';

/**
 * A home browser: one daemon (a Raspberry Pi, a Mac, …) the user connected. Like Toolkien's
 * workspaces for MCP clients: each client works on one machine at a time (`mcpActiveMachine`).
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
		/** URL and tool identifier, unique per user (`casa`, `ufficio`) */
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
 * Active machine of one MCP client for one user (Toolkien's `mcp_active_workspace`): chosen on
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
	'auth'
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
