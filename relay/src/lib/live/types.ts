/**
 * The live-view protocol between the relay and a viewer (relay site or chat panel). Frames are
 * binary messages (`decodeFrame` from `protocol`); everything else is JSON.
 */
import type { ActionReview, BrowserState, FieldBox, HumanInput } from 'protocol';

export type LiveApproval = {
	id: string;
	machineId: string;
	status: 'pending' | 'approved' | 'rejected' | 'expired' | 'done' | 'failed';
	summary: string;
	reasons: string[];
	url: string;
	host: string;
	/** The agent's own words: shown as such */
	intent: string | null;
	clientName: string | null;
	createdAt: number;
	expiresAt: number;
	screenshot: string | null;
	box: ActionReview['box'];
};

export type LiveHandoff = {
	id: string;
	machineId: string;
	status: 'open' | 'done' | 'cancelled' | 'expired';
	reason: string;
	clientName: string | null;
	createdAt: number;
	note: string | null;
};

export type LiveState = {
	type: 'state';
	via: 'chat' | 'web';
	/** The machine this viewer watches */
	machine: { id: string; name: string; slug: string };
	daemon: { online: boolean; browser: string | null };
	browser: BrowserState | null;
	approvals: LiveApproval[];
	handoff: LiveHandoff | null;
	canApprove: boolean;
};

export type LiveNotice = { type: 'notice'; level: 'info' | 'error'; message: string };

/** Where the page's text fields are (0..1 of the frame): a tap there opens the device keyboard */
export type LiveFields = { type: 'fields'; fields: FieldBox[] };

export type ViewerMessage =
	| { type: 'input'; input: HumanInput }
	| { type: 'approval'; id: string; decision: 'approve' | 'reject' }
	| { type: 'handoff'; id: string; action: 'done' | 'cancel'; note?: string };
