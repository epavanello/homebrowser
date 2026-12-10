import { describe, expect, test } from 'vitest';
import { createMcpEndpoint, originPolicy } from './endpoint.ts';

describe('origin policy', () => {
	test('production accepts only its own origin', () => {
		const allowed = originPolicy('https://browser.example.com', false);
		expect(allowed('https://browser.example.com')).toBe(true);
		expect(allowed('https://evil.example')).toBe(false);
		expect(allowed('http://localhost:6274')).toBe(false);
	});
	test('development also accepts loopback (MCP Inspector)', () => {
		expect(originPolicy('http://localhost:5173', true)('http://localhost:6274')).toBe(true);
	});
});

describe('endpoint pipeline', () => {
	const base = {
		handle: async () => new Response('handled'),
		loadClient: async () => ({ name: 'Claude', disabled: false }),
		hasLiveGrant: async () => true,
		resourceMetadataUrl: 'https://browser.example.com/.well-known/oauth-protected-resource/mcp',
		checkRateLimit: () => ({ allowed: true, retryAfterMs: 0 }),
		isAllowedOrigin: () => true
	};
	const claims = { sub: 'owner', azp: 'client' };
	const request = () => new Request('https://browser.example.com/mcp', { method: 'POST' });

	test('a granted client reaches the handler', async () => {
		const endpoint = createMcpEndpoint({ ...base, verify: (r, next) => next(r, claims) });
		expect(await (await endpoint(request(), { clientAddress: '1.2.3.4' })).text()).toBe('handled');
	});

	test('a disconnected client gets the OAuth challenge again', async () => {
		const endpoint = createMcpEndpoint({
			...base,
			hasLiveGrant: async () => false,
			verify: (r, next) => next(r, claims)
		});
		const response = await endpoint(request(), { clientAddress: '1.2.3.4' });
		expect(response.status).toBe(401);
		expect(response.headers.get('WWW-Authenticate')).toContain('resource_metadata=');
	});

	test('each account has its own request budget', async () => {
		const limited = (key: string) => ({
			allowed: !key.startsWith('mcp:user:busy'),
			retryAfterMs: 5000
		});
		const busy = createMcpEndpoint({
			...base,
			checkRateLimit: limited,
			verify: (r, next) => next(r, { sub: 'busy', azp: 'client' })
		});
		const response = await busy(request(), { clientAddress: '1.2.3.4' });
		expect(response.status).toBe(429);
		expect(response.headers.get('Retry-After')).toBe('5');
		const calm = createMcpEndpoint({
			...base,
			checkRateLimit: limited,
			verify: (r, next) => next(r, claims)
		});
		expect(await (await calm(request(), { clientAddress: '1.2.3.4' })).text()).toBe('handled');
	});

	test('GET is not served (stateless server)', async () => {
		const endpoint = createMcpEndpoint({ ...base, verify: (r, next) => next(r, claims) });
		const response = await endpoint(new Request('https://browser.example.com/mcp'), {
			clientAddress: '1.2.3.4'
		});
		expect(response.status).toBe(405);
	});
});
