import { index, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { createdAt, id, json, timestamp } from './columns.ts';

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
	(table) => [index('approval_status_idx').on(table.status, table.createdAt)]
);

export const HANDOFF_STATUSES = ['open', 'done', 'cancelled', 'expired'] as const;
export type HandoffStatus = (typeof HANDOFF_STATUSES)[number];

/** The agent asked the owner to take over (login, captcha, payment) */
export const handoff = sqliteTable(
	'handoff',
	{
		id: id(),
		createdAt: createdAt(),
		status: text('status', { enum: HANDOFF_STATUSES }).notNull().default('open'),
		reason: text('reason').notNull(),
		clientName: text('client_name'),
		closedAt: timestamp('closed_at'),
		/** What the owner wrote back when handing control back */
		note: text('note')
	},
	(table) => [index('handoff_status_idx').on(table.status, table.createdAt)]
);

export const ACTIVITY_KINDS = ['tool', 'approval', 'handoff', 'daemon', 'viewer', 'auth'] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

/** Append-only activity log: who did what, never page content or typed text */
export const activity = sqliteTable(
	'activity',
	{
		id: id(),
		at: createdAt('at'),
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
