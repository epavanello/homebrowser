/**
 * Secrets the owner types never reach the agent. Accessibility snapshots include the VALUE of
 * every text field, password fields included, and screenshots show card numbers. So before
 * anything leaves the browser for the model:
 * - the values of sensitive fields (passwords, card data, one-time codes, every field inside a
 *   payment provider's frame) are collected from all frames and redacted from the text;
 * - screenshots paint over those fields and over payment frames.
 *
 * The live view (the owner's own eyes) is not touched.
 */
import type { Locator, Page } from 'patchright';
import { hostMatches, PAYMENT_HOSTS } from './guard.ts';

export const REDACTED = '[redacted]';

/** CSS for the fields whose values are secret (frames of payment hosts: every field) */
const SENSITIVE_SELECTOR = [
	'input[type=password]',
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

function frameIsPayment(url: string, extraHosts: string[]): boolean {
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
				.evaluate(
					({ selector, everyField }) =>
						[...document.querySelectorAll(everyField ? 'input, textarea' : selector)]
							.map((field) => (field as HTMLInputElement).value)
							.filter(Boolean),
					{ selector: SENSITIVE_SELECTOR, everyField: all }
				)
				.catch(() => [] as string[]);
			for (const value of found) if (value.length >= MIN_SECRET_LENGTH) values.add(value);
		})
	);
	return [...values];
}

export function redact(text: string, secrets: string[]): string {
	let result = text;
	// Longest first, so a secret containing another one is removed whole
	for (const secret of [...secrets].sort((a, b) => b.length - a.length)) {
		result = result.split(secret).join(REDACTED);
	}
	return result;
}

/** What a screenshot must paint over: sensitive fields and payment frames */
export function screenshotMask(page: Page, extraPaymentHosts: string[] = []): Locator[] {
	const hosts = [...PAYMENT_HOSTS, ...extraPaymentHosts].map((host) => host.split('/')[0]);
	const frames = hosts.map((host) => `iframe[src*="${host}"]`).join(', ');
	return [page.locator(SENSITIVE_SELECTOR), page.locator(frames)];
}
