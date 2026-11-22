/**
 * The agent view's checks and helpers (pure): what the relay may ask of the owner's debug panel
 * is checked here again, because the daemon trusts no wire input. Only the agent's own element
 * actions by ref exist; nothing a model could not already do through its tools.
 */
import type { Action, DebugAction, ReadParams } from 'protocol';
import { RpcFailure } from './errors.ts';

/** `e12`, `f1e3`: the refs page views give */
export const REF_PATTERN = /^(?:f\d{1,4})?e\d{1,9}$/;
const MAX_TEXT = 5000;
const MAX_VALUES = 50;

const bad = (message: string) => new RpcFailure('BAD_INPUT', message);

function refOf(value: unknown): string {
	if (typeof value !== 'string' || !REF_PATTERN.test(value)) {
		throw bad('A ref from the page view is required (like e12 or f1e3).');
	}
	return value;
}

/** An agent-view action → the agent's `Action` (by ref only: no locators, keys or navigation) */
export function debugActionToAction(raw: unknown): Action {
	if (typeof raw !== 'object' || raw === null) throw bad('An action is required.');
	const action = raw as Partial<Record<keyof DebugAction | 'text' | 'submit' | 'values', unknown>>;
	const ref = refOf(action.ref);
	switch (action.kind) {
		case 'click':
			return { kind: 'click', ref };
		case 'type': {
			if (typeof action.text !== 'string' || action.text.length > MAX_TEXT) {
				throw bad(`Text of at most ${MAX_TEXT} characters is required.`);
			}
			return { kind: 'type', ref, text: action.text, submit: action.submit === true };
		}
		case 'select': {
			const values = action.values;
			if (
				!Array.isArray(values) ||
				values.length === 0 ||
				values.length > MAX_VALUES ||
				!values.every((value) => typeof value === 'string' && value.length <= 500)
			) {
				throw bad('Choose at least one option.');
			}
			return { kind: 'select', ref, values: values as string[] };
		}
		default:
			throw bad('The agent view can click, type and select.');
	}
}

/** `read` parameters from the wire: a chunk number (1…1000) or a search, else the current view */
export function parseReadParams(raw: Record<string, unknown>): ReadParams {
	const tabId = typeof raw.tabId === 'string' ? raw.tabId : undefined;
	const find = typeof raw.find === 'string' ? raw.find.trim().slice(0, 200) : '';
	if (find) return { tabId, find };
	if (raw.page === undefined || raw.page === null) return { tabId };
	const page = raw.page;
	if (typeof page !== 'number' || !Number.isInteger(page) || page < 1 || page > 1000) {
		throw bad('page is a chunk number: 1, 2, 3…');
	}
	return { tabId, page };
}

/**
 * Runs one task per key at a time: a call made while the same key is in flight gets that
 * task's result instead of starting another (a panel asking twice for the same view).
 */
export class Coalescer<T> {
	#inFlight = new Map<string, Promise<T>>();

	run(key: string, task: () => Promise<T>): Promise<T> {
		const running = this.#inFlight.get(key);
		if (running) return running;
		const started = task().finally(() => {
			if (this.#inFlight.get(key) === started) this.#inFlight.delete(key);
		});
		this.#inFlight.set(key, started);
		return started;
	}

	get size(): number {
		return this.#inFlight.size;
	}
}
