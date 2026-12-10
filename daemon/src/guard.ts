/**
 * The action guard: decides, without the model, which agent actions run, which wait for the
 * human's approval and which only the human may do. Pure functions over facts collected from
 * the page (`ElementFacts`), so every rule is unit-tested.
 *
 * - `block`: typing secrets (passwords, card data, one-time codes). The profile stores no
 *   passwords and the agent never sees them: the human types them in the live view (handoff).
 * - `confirm`: actions that commit something (pay, buy, book, delete, publish or send a post,
 *   reply, comment or message), anything inside a
 *   payment provider's page or frame, and submitting a form that holds payment fields.
 * - `allow`: everything else (reading, searching, filling ordinary fields, navigating).
 *
 * The rules lean towards asking: a false "please confirm" costs the human one tap, a missed
 * purchase costs money.
 */
import type { Action } from 'protocol';

export type FormFacts = {
	hasPassword: boolean;
	/** Fields whose name/id/autocomplete/label looks like card or bank data */
	paymentFields: number;
	/** Label of the form's submit button, if any */
	submitLabel: string;
};

export type ElementFacts = {
	tag: string;
	/** `type` attribute of inputs and buttons, lowercase */
	type: string;
	role: string;
	/** Accessible name or visible text, trimmed */
	name: string;
	autocomplete: string;
	/** name, id, placeholder, aria-label and autocomplete of the field itself, lowercase */
	fieldHints: string;
	isSubmit: boolean;
	href: string;
	/** Host of the frame the element lives in (payment iframes: js.stripe.com, …) */
	frameHost: string;
	form: FormFacts | null;
};

export type PageFacts = { url: string; host: string };

export type GuardConfig = {
	blockedHosts: string[];
	extraConfirmWords: string[];
	extraPaymentHosts: string[];
};

export type Verdict =
	| { verdict: 'allow' }
	| { verdict: 'confirm'; reasons: string[] }
	| { verdict: 'block'; reason: string };

const ALLOW: Verdict = { verdict: 'allow' };

/** Payment providers and 3-D Secure pages: suffix match on the host */
export const PAYMENT_HOSTS = [
	'paypal.com',
	'paypalobjects.com',
	'stripe.com',
	'stripe.network',
	'adyen.com',
	'braintreegateway.com',
	'braintree-api.com',
	'checkout.com',
	'klarna.com',
	'satispay.com',
	'nexigroup.com',
	'nexi.it',
	'worldpay.com',
	'pay.google.com',
	'payments.google.com',
	'apple.com/apple-pay',
	'amazonpay.com',
	'scalapay.com',
	'mollie.com',
	'sumup.com',
	'axerve.com',
	'gestpay.net',
	'unicredit.it',
	'cardinalcommerce.com',
	'3dsecure.io',
	'securecode.com'
];

/**
 * Words on buttons/links that commit something: pay, buy, order, book, send, delete. Matched on
 * whole words, case- and accent-insensitive. Italian, English, German, French, Spanish.
 */
const COMMIT_PATTERNS: RegExp[] = [
	// pay
	/\b(pay|paga|pagare|pagar|payer|bezahlen|zahlen)\b/,
	/\b(paga ora|pay now|zahlungspflichtig)\b/,
	/\bprocedi al pagamento\b/,
	// buy / order
	/\b(buy|purchase|acquista|acquistare|compra|comprare|comprar|acheter|kaufen)\b/,
	/\b(place|complete|confirm|submit) (your )?(order|purchase|payment|booking|reservation)\b/,
	/\b(conferma|completa|concludi) (l'|il |la |e )?(ordine|acquisto|pagamento|prenotazione|paga)\b/,
	/\b(ordina|ordinare|order now|commander|bestellen|pedir)\b/,
	// book / reserve
	/\b(book|book now|reserve|prenota|prenotare|prenota ora|reservar|reserver|buchen)\b/,
	// subscribe / donate / money transfer
	/\b(subscribe|abbonati|iscriviti a pagamento|donate|dona|transfer|bonifico|send money|invia denaro)\b/,
	// destructive
	/\b(delete|elimina|cancella) (account|profilo|ordine|order|prenotazione|booking)\b/,
	/\b(cancel|annulla|disdici) (booking|order|subscription|prenotazione|ordine|abbonamento)\b/
];

/** An amount with a currency on a button ("Pay €48,90", "48.90 EUR") */
const AMOUNT = /(€|\$|£|\beur\b|\busd\b|\bchf\b)\s?\d|\d[\d.,]*\s?(€|\$|£|\beur\b|\busd\b|\bchf\b)/;

/** Field hints of card and bank data */
const PAYMENT_FIELD =
	/(cc-(number|csc|exp|name)|card.?number|cardnumber|numero.?carta|\bcvv\b|\bcvc\b|\bcsc\b|security.?code|codice.?(di )?sicurezza|expir|scadenza|\biban\b)/;
const OTP_FIELD = /(one-time-code|\botp\b|codice.?(di )?verifica|verification.?code)/;

export const normalize = (text: string) =>
	text
		.normalize('NFD')
		.replace(/\p{Diacritic}/gu, '')
		.toLowerCase()
		.replace(/\s+/g, ' ')
		.trim();

export const hostMatches = (host: string, list: string[]) => {
	const h = host.toLowerCase();
	return list.some((entry) => {
		const domain = entry.split('/')[0]!;
		return h === domain || h.endsWith(`.${domain}`);
	});
};

/**
 * Whole labels of buttons that publish or send something in the owner's name: a post, a reply,
 * a comment, a message. Matched on the entire label only, so openers such as "3 replies. Reply",
 * "Create post" or "Comments" stay free while the composer's own button asks.
 */
const PUBLISH_LABELS = new Set([
	'post',
	'post all',
	'post now',
	'publish',
	'publish now',
	'pubblica',
	'pubblica ora',
	'publicar',
	'publier',
	'veroffentlichen',
	'tweet',
	'reply',
	'reply all',
	'rispondi',
	'responder',
	'repondre',
	'antworten',
	'comment',
	'commenta',
	'send',
	'send now',
	'invia',
	'enviar',
	'envoyer',
	'senden',
	'schedule',
	'schedule all',
	'programma',
	'submit',
	'upload'
]);

export function isCommitLabel(label: string, extraWords: string[] = []): boolean {
	const text = normalize(label);
	if (!text) return false;
	if (PUBLISH_LABELS.has(text)) return true;
	if (COMMIT_PATTERNS.some((pattern) => pattern.test(text))) return true;
	if (AMOUNT.test(text) && text.length < 60) return true;
	return extraWords.some((word) => new RegExp(`\\b${escape(normalize(word))}\\b`).test(text));
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const isPaymentField = (facts: Pick<ElementFacts, 'fieldHints' | 'autocomplete'>) =>
	PAYMENT_FIELD.test(`${facts.autocomplete} ${facts.fieldHints}`);

export const isOtpField = (facts: Pick<ElementFacts, 'fieldHints' | 'autocomplete'>) =>
	OTP_FIELD.test(`${facts.autocomplete} ${facts.fieldHints}`);

/** Navigation is allowed except to hosts the owner blocked */
export function assessNavigation(url: string, config: GuardConfig): Verdict {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return { verdict: 'block', reason: 'This is not a valid URL.' };
	}
	if (!['http:', 'https:', 'about:'].includes(parsed.protocol)) {
		return { verdict: 'block', reason: `Only http(s) pages can be opened, not ${parsed.protocol}` };
	}
	if (hostMatches(parsed.hostname, config.blockedHosts)) {
		return { verdict: 'block', reason: `${parsed.hostname} is on the owner's blocked list.` };
	}
	return ALLOW;
}

/**
 * Decides an element action. `element` is the target (click/type/select) or the focused element
 * (press). Navigation and scrolling never reach here.
 */
export function assessElementAction(
	action: Action,
	element: ElementFacts | null,
	page: PageFacts,
	config: GuardConfig
): Verdict {
	const paymentHosts = [...PAYMENT_HOSTS, ...config.extraPaymentHosts];
	const onPaymentHost =
		hostMatches(page.host, paymentHosts) ||
		(element !== null && element.frameHost !== '' && hostMatches(element.frameHost, paymentHosts));
	const label = element?.name ?? '';
	const reasons: string[] = [];

	switch (action.kind) {
		case 'type': {
			if (!element) return ALLOW;
			if (element.type === 'password') {
				return {
					verdict: 'block',
					reason: 'Passwords are typed by the owner, never by the agent. Ask for a handoff.'
				};
			}
			if (isPaymentField(element) || onPaymentHost) {
				return {
					verdict: 'block',
					reason:
						'Card and bank details are typed by the owner, never by the agent. Ask for a handoff.'
				};
			}
			if (isOtpField(element)) {
				return {
					verdict: 'block',
					reason: 'One-time codes reach the owner, not the agent. Ask for a handoff.'
				};
			}
			if (action.submit) {
				if (element.form && element.form.paymentFields > 0) {
					reasons.push('Pressing Enter submits a form with payment fields.');
				}
				if (element.form && isCommitLabel(element.form.submitLabel, config.extraConfirmWords)) {
					reasons.push(`Pressing Enter submits the form ("${element.form.submitLabel}").`);
				}
			}
			break;
		}
		case 'press': {
			if (!element || !['Enter', 'NumpadEnter'].includes(action.key)) return ALLOW;
			if (element.form && element.form.paymentFields > 0) {
				reasons.push('Enter submits a form with payment fields.');
			}
			if (element.form && isCommitLabel(element.form.submitLabel, config.extraConfirmWords)) {
				reasons.push(`Enter submits the form ("${element.form.submitLabel}").`);
			}
			if (isCommitLabel(label, config.extraConfirmWords)) {
				reasons.push(`Enter activates "${label}".`);
			}
			break;
		}
		case 'click': {
			if (!element) return ALLOW;
			if (isCommitLabel(label, config.extraConfirmWords)) {
				reasons.push(
					PUBLISH_LABELS.has(normalize(label))
						? `"${truncate(label)}" publishes or sends something in the owner's name.`
						: `"${truncate(label)}" looks like it commits a payment, order or booking.`
				);
			}
			if (element.isSubmit && element.form && element.form.paymentFields > 0) {
				reasons.push('It submits a form with payment fields.');
			}
			break;
		}
		case 'select':
			// Choosing an option never commits anything by itself
			return onPaymentHost
				? { verdict: 'confirm', reasons: ['This field is on a payment page.'] }
				: ALLOW;
		default:
			return ALLOW;
	}

	if (onPaymentHost) reasons.push('The page or frame belongs to a payment provider.');
	return reasons.length ? { verdict: 'confirm', reasons } : ALLOW;
}

const truncate = (text: string, max = 80) => (text.length > max ? `${text.slice(0, max)}…` : text);

/**
 * Setting files on a file input (scripts' `setInputFiles`, files the daemon downloaded from public
 * https URLs). It commits nothing by itself (the site's own Post or Upload button does, and is
 * judged as any click), so it is allowed, but only on a real `<input type=file>` and never inside
 * a payment provider's page or frame.
 */
export function assessUpload(
	element: ElementFacts | null,
	page: PageFacts,
	config: GuardConfig
): Verdict {
	if (!element || element.tag !== 'input' || element.type !== 'file') {
		return { verdict: 'block', reason: 'Files can only be set on an <input type="file">.' };
	}
	const paymentHosts = [...PAYMENT_HOSTS, ...config.extraPaymentHosts];
	if (
		hostMatches(page.host, paymentHosts) ||
		(element.frameHost !== '' && hostMatches(element.frameHost, paymentHosts))
	) {
		return { verdict: 'block', reason: 'No files are uploaded to a payment provider.' };
	}
	return ALLOW;
}
