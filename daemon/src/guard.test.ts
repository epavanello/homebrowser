import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
	assessElementAction,
	assessNavigation,
	isCommitLabel,
	type ElementFacts,
	type GuardConfig
} from './guard.ts';

const config: GuardConfig = {
	blockedHosts: ['bank.example'],
	extraConfirmWords: [],
	extraPaymentHosts: []
};
const page = { url: 'https://shop.example.com/checkout', host: 'shop.example.com' };

const el = (overrides: Partial<ElementFacts> = {}): ElementFacts => ({
	tag: 'button',
	type: '',
	role: 'button',
	name: '',
	autocomplete: '',
	fieldHints: '',
	isSubmit: false,
	href: '',
	frameHost: 'shop.example.com',
	form: null,
	...overrides
});

describe('commit labels', () => {
	for (const label of [
		'Paga ora',
		'Pay €48.90',
		'Acquista',
		'Conferma e paga',
		'Procedi al pagamento',
		'Place order',
		'Prenota',
		'Book now',
		'Jetzt kaufen',
		'48,90 €',
		'Elimina account',
		'Post',
		'Post all',
		'Reply',
		'Pubblica',
		'Comment',
		'Send',
		'Schedule'
	]) {
		test(`"${label}" needs approval`, () => assert.equal(isCommitLabel(label), true));
	}
	for (const label of [
		'Search',
		'Cerca',
		'Accept all cookies',
		'Next',
		'Show more results',
		'Sign in',
		'Round trip',
		'Payment methods we accept',
		'0 Replies. Reply',
		'Create post',
		'Add another post',
		'12 comments',
		'Schedule post',
		'Posts'
	]) {
		test(`"${label}" runs`, () => assert.equal(isCommitLabel(label), false));
	}
	test('owner words extend the list', () =>
		assert.equal(isCommitLabel('Submit application', ['submit application']), true));
});

describe('element actions', () => {
	test('clicking "Pay" waits for approval', () => {
		const verdict = assessElementAction(
			{ kind: 'click', ref: 'e1' },
			el({ name: 'Pay €48.90' }),
			page,
			config
		);
		assert.equal(verdict.verdict, 'confirm');
	});

	test('clicking a search button runs', () => {
		const verdict = assessElementAction(
			{ kind: 'click', ref: 'e1' },
			el({ name: 'Search' }),
			page,
			config
		);
		assert.deepEqual(verdict, { verdict: 'allow' });
	});

	test('typing a password is blocked', () => {
		const verdict = assessElementAction(
			{ kind: 'type', ref: 'e1', text: 'x' },
			el({ tag: 'input', type: 'password' }),
			page,
			config
		);
		assert.equal(verdict.verdict, 'block');
	});

	test('typing a card number is blocked', () => {
		const verdict = assessElementAction(
			{ kind: 'type', ref: 'e1', text: '4111' },
			el({ tag: 'input', type: 'text', autocomplete: 'cc-number' }),
			page,
			config
		);
		assert.equal(verdict.verdict, 'block');
	});

	test('typing inside a Stripe frame is blocked', () => {
		const verdict = assessElementAction(
			{ kind: 'type', ref: 'f1e2', text: '4111' },
			el({ tag: 'input', type: 'text', frameHost: 'js.stripe.com' }),
			page,
			config
		);
		assert.equal(verdict.verdict, 'block');
	});

	test('typing a destination runs, also with submit', () => {
		const verdict = assessElementAction(
			{ kind: 'type', ref: 'e1', text: 'Rome', submit: true },
			el({
				tag: 'input',
				type: 'text',
				fieldHints: 'destination',
				form: { hasPassword: false, paymentFields: 0, submitLabel: 'Search' }
			}),
			page,
			config
		);
		assert.deepEqual(verdict, { verdict: 'allow' });
	});

	test('Enter in a payment form waits for approval', () => {
		const verdict = assessElementAction(
			{ kind: 'press', key: 'Enter' },
			el({ tag: 'input', form: { hasPassword: false, paymentFields: 2, submitLabel: 'Continue' } }),
			page,
			config
		);
		assert.equal(verdict.verdict, 'confirm');
	});

	test('any click on a payment provider waits for approval', () => {
		const verdict = assessElementAction(
			{ kind: 'click', ref: 'e1' },
			el({ name: 'Continua' }),
			{ url: 'https://www.paypal.com/checkoutnow', host: 'www.paypal.com' },
			config
		);
		assert.equal(verdict.verdict, 'confirm');
	});
});

describe('navigation', () => {
	test('blocked hosts are refused, subdomains included', () => {
		assert.equal(assessNavigation('https://online.bank.example/login', config).verdict, 'block');
	});
	test('non-web schemes are refused', () => {
		assert.equal(assessNavigation('file:///etc/passwd', config).verdict, 'block');
		assert.equal(assessNavigation('chrome://settings', config).verdict, 'block');
	});
	test('ordinary pages open', () => {
		assert.deepEqual(assessNavigation('https://www.example.org', config), { verdict: 'allow' });
	});
});
