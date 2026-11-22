/**
 * Locators of scripts (plugins). A script's `page.getByRole(…).nth(2)` reaches the daemon as a
 * chain of steps (JSON); here each step is checked against a short list of Playwright methods
 * and rebuilt on the real page. Nothing else of Playwright is reachable: no frames, no evaluate,
 * no selector engines that enter frames.
 */
import type { Frame, Locator, Page } from 'patchright';
import type { LocatorChain, LocatorStep, RoleOptions } from 'protocol';
import { RpcFailure } from './errors.ts';

const MAX_STEPS = 20;
const MAX_TEXT = 1000;

const ROLE_FLAGS = ['checked', 'disabled', 'expanded', 'includeHidden', 'pressed', 'selected'];
const TEXT_METHODS = ['getByText', 'getByLabel', 'getByPlaceholder', 'getByAltText', 'getByTitle'];

const bad = (message: string) => new RpcFailure('BAD_INPUT', message);

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

function text(value: unknown, what: string): string {
	if (typeof value !== 'string' || value.length === 0 || value.length > MAX_TEXT) {
		throw bad(`${what} must be a non-empty string (regular expressions are not supported).`);
	}
	return value;
}

function onlyKeys(value: Record<string, unknown>, allowed: string[], method: string): void {
	for (const key of Object.keys(value)) {
		if (!allowed.includes(key)) throw bad(`${method}: option "${key}" is not supported.`);
	}
}

function roleOptions(value: unknown): RoleOptions | undefined {
	if (value === undefined) return undefined;
	if (!isObject(value)) throw bad('getByRole: options must be an object.');
	onlyKeys(value, ['name', 'exact', 'level', ...ROLE_FLAGS], 'getByRole');
	const options: RoleOptions = {};
	if (value.name !== undefined) options.name = text(value.name, 'getByRole name');
	if (value.exact !== undefined) options.exact = value.exact === true;
	if (value.level !== undefined) {
		if (!Number.isInteger(value.level)) throw bad('getByRole: level must be an integer.');
		options.level = value.level as number;
	}
	for (const flag of ROLE_FLAGS) {
		if (value[flag] !== undefined) {
			if (typeof value[flag] !== 'boolean') throw bad(`getByRole: ${flag} must be a boolean.`);
			(options as Record<string, boolean>)[flag] = value[flag] as boolean;
		}
	}
	return options;
}

/** Checks a chain received from the relay; returns it typed, or throws BAD_INPUT */
export function validateChain(value: unknown): LocatorChain {
	if (!Array.isArray(value) || value.length === 0 || value.length > MAX_STEPS) {
		throw bad(`A locator is a chain of 1 to ${MAX_STEPS} steps.`);
	}
	return value.map((raw, index): LocatorStep => {
		if (!Array.isArray(raw) || typeof raw[0] !== 'string') throw bad('Malformed locator step.');
		const [method, first, second] = raw as [string, unknown, unknown];
		if (index === 0 && ['first', 'last', 'nth', 'filter'].includes(method)) {
			throw bad(`${method}() is a method of a locator, not of the page.`);
		}
		switch (method) {
			case 'locator': {
				const selector = text(first, 'locator selector');
				// `internal:` engines enter frames and reach what the chain could not name otherwise
				if (/internal:/i.test(selector)) throw bad('internal: selectors are not supported.');
				return ['locator', selector];
			}
			case 'getByRole': {
				const role = text(first, 'role');
				if (!/^[a-z]{2,40}$/.test(role)) throw bad(`"${role}" is not an ARIA role.`);
				const options = roleOptions(second);
				return options ? ['getByRole', role, options] : ['getByRole', role];
			}
			case 'getByTestId':
				return ['getByTestId', text(first, 'test id')];
			case 'first':
			case 'last':
				return [method];
			case 'nth': {
				if (!Number.isInteger(first) || (first as number) < -1 || (first as number) > 10_000) {
					throw bad('nth() takes an integer index.');
				}
				return ['nth', first as number];
			}
			case 'filter': {
				if (!isObject(first)) throw bad('filter() takes an options object.');
				onlyKeys(first, ['hasText', 'hasNotText', 'visible'], 'filter');
				const options: { hasText?: string; hasNotText?: string; visible?: boolean } = {};
				if (first.hasText !== undefined) options.hasText = text(first.hasText, 'hasText');
				if (first.hasNotText !== undefined) {
					options.hasNotText = text(first.hasNotText, 'hasNotText');
				}
				if (first.visible !== undefined) options.visible = first.visible === true;
				return ['filter', options];
			}
			default: {
				if (!TEXT_METHODS.includes(method)) {
					throw bad(`${method}() is not available to scripts.`);
				}
				const value = text(first, `${method} text`);
				if (second === undefined) return [method as 'getByText', value];
				if (!isObject(second)) throw bad(`${method}: options must be an object.`);
				onlyKeys(second, ['exact'], method);
				return [method as 'getByText', value, { exact: second.exact === true }];
			}
		}
	});
}

/** Rebuilds a (validated) chain on the page (or one of its frames: `inspect` checks locators there) */
export function buildLocator(page: Page | Frame, chain: LocatorChain): Locator {
	const steps = validateChain(chain);
	let current: Page | Frame | Locator = page;
	const locator = () => {
		if (current === page) throw bad('This method needs a locator first.');
		return current as Locator;
	};
	for (const step of steps) {
		switch (step[0]) {
			case 'locator':
				current = current.locator(step[1]);
				break;
			case 'getByRole':
				current = current.getByRole(step[1] as Parameters<Page['getByRole']>[0], step[2]);
				break;
			case 'getByText':
				current = current.getByText(step[1], step[2]);
				break;
			case 'getByLabel':
				current = current.getByLabel(step[1], step[2]);
				break;
			case 'getByPlaceholder':
				current = current.getByPlaceholder(step[1], step[2]);
				break;
			case 'getByAltText':
				current = current.getByAltText(step[1], step[2]);
				break;
			case 'getByTitle':
				current = current.getByTitle(step[1], step[2]);
				break;
			case 'getByTestId':
				current = current.getByTestId(step[1]);
				break;
			case 'first':
				current = locator().first();
				break;
			case 'last':
				current = locator().last();
				break;
			case 'nth':
				current = locator().nth(step[1]);
				break;
			case 'filter':
				current = locator().filter(step[1]);
				break;
		}
	}
	return locator();
}
