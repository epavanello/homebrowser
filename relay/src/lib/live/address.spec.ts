import { describe, expect, it } from 'vitest';
import { addressTarget, googleSearch } from './address.ts';

describe('addressTarget', () => {
	it('opens URLs as typed', () => {
		expect(addressTarget('https://example.com/a?b=1')).toBe('https://example.com/a?b=1');
		expect(addressTarget('  HTTP://Example.com ')).toBe('http://example.com/');
	});

	it('adds https to hosts', () => {
		expect(addressTarget('example.com')).toBe('https://example.com/');
		expect(addressTarget('www.trenitalia.com/it/orari')).toBe(
			'https://www.trenitalia.com/it/orari'
		);
		expect(addressTarget('sub.example.co.uk:8443/x#y')).toBe('https://sub.example.co.uk:8443/x#y');
		expect(addressTarget('caffè.it')).toBe('https://xn--caff-8oa.it/');
	});

	it('uses http on the local network', () => {
		expect(addressTarget('localhost:5173')).toBe('http://localhost:5173/');
		expect(addressTarget('192.168.1.10/admin')).toBe('http://192.168.1.10/admin');
	});

	it('searches everything else', () => {
		expect(addressTarget('meteo milano')).toBe(googleSearch('meteo milano'));
		expect(addressTarget('pizza')).toBe(googleSearch('pizza'));
		expect(addressTarget('example.com is down?')).toBe(googleSearch('example.com is down?'));
		expect(addressTarget('3.14')).toBe(googleSearch('3.14'));
		expect(addressTarget('?example.com')).toBe(googleSearch('example.com'));
		expect(googleSearch('a b&c')).toBe('https://www.google.com/search?q=a%20b%26c');
	});

	it('ignores empty input', () => {
		expect(addressTarget('   ')).toBeNull();
		expect(addressTarget('?')).toBeNull();
	});
});
