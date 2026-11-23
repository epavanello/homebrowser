/**
 * The live-view protocol between the relay and a viewer (relay site or chat panel). Frames are
 * binary messages (`decodeFrame` from `protocol`); everything else is JSON.
 */
import type {
	ActionReview,
	ActResult,
	BrowserState,
	DebugAction,
	FieldBox,
	HumanInput
} from 'protocol';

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
	/**
	 * The agent view (debug panel): `ready`, `update` (the daemon predates it), `off` (not for
	 * this viewer: only the relay site, where the owner signed in, has it)
	 */
	agentView: 'ready' | 'update' | 'off';
};

export type LiveNotice = { type: 'notice'; level: 'info' | 'error'; message: string };

/** Where the page's text fields are (0..1 of the frame): a tap there opens the device keyboard */
export type LiveFields = { type: 'fields'; fields: FieldBox[] };

/** The link under the pointer on the live view (null: none), for the status bubble */
export type LiveLink = { type: 'link'; url: string | null };

/**
 * What the agent view asks, by request id: a view (`page` / `find` read from the panel's own
 * position), the last view sent to the agent, an action by ref (the agent's path, guard
 * included), where a ref is on the frame, which element is at a point of the frame.
 */
export type AgentViewRequest =
	| { kind: 'view'; tabId?: string; page?: number; find?: string }
	| { kind: 'last'; tabId?: string }
	| { kind: 'act'; tabId?: string; action: DebugAction }
	| { kind: 'box'; tabId?: string; ref: string; reveal?: boolean }
	| { kind: 'inspect'; tabId?: string; x: number; y: number };

/** An action's outcome as the agent would get it; a parked one carries its approval id */
export type AgentViewActResult =
	| Exclude<ActResult, { status: 'needs_approval' }>
	| {
			status: 'needs_approval';
			approvalId: string;
			review: Omit<ActionReview, 'screenshot'>;
	  };

export type AgentViewReply =
	| { type: 'debug'; id: number; ok: true; result: unknown }
	| { type: 'debug'; id: number; ok: false; error: { code: string; message: string } };

/** An approval asked from the agent view was decided on this viewer: the action's outcome */
export type AgentViewApproved = {
	type: 'debug-approved';
	approvalId: string;
	status: LiveApproval['status'];
	result: ActResult | null;
	error: string | null;
};

export type ViewerMessage =
	| { type: 'input'; input: HumanInput }
	| { type: 'debug'; id: number; request: AgentViewRequest }
	| { type: 'approval'; id: string; decision: 'approve' | 'reject' }
	| { type: 'handoff'; id: string; action: 'done' | 'cancel'; note?: string };
