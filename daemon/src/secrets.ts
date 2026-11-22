/**
 * Secrets the owner types never reach the agent. Page views show the VALUE of text fields,
 * pages may echo what was typed, and screenshots show card numbers. So before anything leaves
 * the browser for the model:
 * - page views never show the value of a sensitive field (`SENSITIVE_SELECTOR`, or any field in
 *   a payment frame), and on top of that
 * - the values of sensitive fields (passwords, card data, one-time codes, every field inside a
 *   payment provider's frame) are collected from all frames and redacted from the text. They
 *   are found with the browser's locators, which pierce shadow roots like the page view does:
 *   sites built from web components (Reddit's faceplate-text-input) keep their inputs in
 *   shadow DOM, where document.querySelectorAll does not look;
 * - screenshots paint over those fields and over payment frames.
 *
 * The live view (the owner's own eyes) is not touched.
 */
import type { Locator, Page } from 'patchright';
import { hostMatches, PAYMENT_HOSTS } from './guard.ts';

export const REDACTED = '[redacted]';

/** CSS for the fields whose values are secret (frames of payment hosts: every field) */
export const SENSITIVE_SELECTOR = [
	'input[type=password]',
	// A password shown with the site's "eye" button is type=text: still a password
	'input[autocomplete="current-password"]',
	'input[autocomplete="new-password"]',
	'input[name*="password" i]',
	'input[id*="password" i]',
	'input[autocomplete^="cc-"]',
	'input[autocomplete="one-time-code"]',
	'input[name*="card" i]',
	'input[name*="cvv" i]',
	'input[name*="cvc" i]',
	'input[name*="iban" i]',
	'input[id*="cardnumber" i]',
	'input[id*="cvv" i]',
	'input[id*="cvc" i]'
].join(', ');

/** Values shorter than this are left alone: redacting "1" would mangle the whole page */
const MIN_SECRET_LENGTH = 3;

export function frameIsPayment(url: string, extraHosts: string[]): boolean {
	try {
		return hostMatches(new URL(url).hostname, [...PAYMENT_HOSTS, ...extraHosts]);
	} catch {
		return false;
	}
}

/** Current values of sensitive fields, in every frame of the page */
export async function secretValues(
	page: Page,
	extraPaymentHosts: string[] = []
): Promise<string[]> {
	const values = new Set<string>();
	await Promise.all(
		page.frames().map(async (frame) => {
			const all = frameIsPayment(frame.url(), extraPaymentHosts);
			const found = await frame
				.locator(all ? 'input, textarea' : SENSITIVE_SELECTOR)
				.evaluateAll((fields) =>
					fields.map((field) => (field as HTMLInputElement).value).filter(Boolean)
				)
				.catch(() => [] as string[]);
			for (const value of found) if (value.length >= MIN_SECRET_LENGTH) values.add(value);
		})
	);
	return [...values];
}

/**
 * Removes every secret from the text, as typed and as JSON quotes it (a value with quotes or
 * backslashes written as an escaped string, which a plain search would miss).
 */
export function redact(text: string, secrets: string[]): string {
	const forms = new Set<string>();
	for (const secret of secrets) {
		forms.add(secret);
		forms.add(JSON.stringify(secret).slice(1, -1));
	}
	let result = text;
	// Longest first, so a secret containing another one is removed whole
	for (const form of [...forms].sort((a, b) => b.length - a.length)) {
		if (form.length >= MIN_SECRET_LENGTH) result = result.split(form).join(REDACTED);
	}
	return result;
}

/** What a screenshot must paint over: sensitive fields and payment frames */
export function screenshotMask(page: Page, extraPaymentHosts: string[] = []): Locator[] {
	const hosts = [...PAYMENT_HOSTS, ...extraPaymentHosts].map((host) => host.split('/')[0]);
	const frames = hosts.map((host) => `iframe[src*="${host}"]`).join(', ');
	return [page.locator(SENSITIVE_SELECTOR), page.locator(frames)];
}
