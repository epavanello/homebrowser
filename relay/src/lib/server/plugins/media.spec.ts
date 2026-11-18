import { describe, expect, test, vi } from 'vitest';

vi.mock('$app/env/private', () => ({
	BETTER_AUTH_SECRET: 'test-secret-0123456789abcdef0123456789',
	ORIGIN: 'https://relay.example'
}));

const { allowedImage, signImages, verifyImage } = await import('./media.ts');

describe('plugin view images', () => {
	test('only https images on the plugin hosts are signed', () => {
		const map = signImages(
			[
				'https://pbs.twimg.com/media/a.jpg',
				'https://evil.example/?d=secret',
				'http://pbs.twimg.com/b.jpg'
			],
			['x.com', 'twimg.com']
		);
		expect(Object.keys(map)).toEqual(['https://pbs.twimg.com/media/a.jpg']);
		const signed = new URL(map['https://pbs.twimg.com/media/a.jpg']!);
		expect(signed.origin + signed.pathname).toBe('https://relay.example/plugin-media');
		const [u, e, s] = ['u', 'e', 's'].map((key) => signed.searchParams.get(key)!);
		expect(verifyImage(u!, e!, s!)).toBe(true);
		expect(verifyImage('https://pbs.twimg.com/other.jpg', e!, s!)).toBe(false);
		expect(verifyImage(u!, String(Number(e) + 1), s!)).toBe(false);
	});

	test('hosts cover their subdomains, nothing else', () => {
		expect(allowedImage('https://abs.twimg.com/x.png', ['twimg.com'])).toBe(true);
		expect(allowedImage('https://twimg.com.evil.example/x.png', ['twimg.com'])).toBe(false);
	});
});
