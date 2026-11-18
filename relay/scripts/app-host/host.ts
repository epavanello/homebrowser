/**
 * A minimal MCP Apps host for tests: renders the relay's `ui://` resource in a sandboxed iframe
 * (opaque origin, like real hosts) with the official AppBridge, and forwards the panel's tool
 * calls to the relay's /mcp with a bearer token. Usage: index.html#relay=…&token=…&tool=…[&resource=ui://…&args={json}]
 */
import { AppBridge, PostMessageTransport } from '@modelcontextprotocol/ext-apps/app-bridge';

const params = new URLSearchParams(location.hash.slice(1));
const relay = params.get('relay')!;
const token = params.get('token')!;
const tool = params.get('tool') ?? 'browser_live';
const resourceUri = params.get('resource') ?? 'ui://homebrowser/live.html';
const toolArgs = JSON.parse(params.get('args') ?? '{}') as Record<string, unknown>;
const log = (text: string) => (document.getElementById('log')!.textContent = text);

let id = 1;
async function rpc(method: string, body: unknown) {
	const response = await fetch(`${relay}/mcp`, {
		method: 'POST',
		headers: {
			Authorization: `Bearer ${token}`,
			'Content-Type': 'application/json',
			Accept: 'application/json, text/event-stream',
			'MCP-Protocol-Version': '2025-11-25'
		},
		body: JSON.stringify({ jsonrpc: '2.0', id: id++, method, params: body })
	});
	const text = await response.text();
	const json = text.trimStart().startsWith('{')
		? JSON.parse(text)
		: JSON.parse(
				text
					.split('\n')
					.filter((l) => l.startsWith('data:'))
					.at(-1)!
					.slice(5)
			);
	if (json.error) throw new Error(JSON.stringify(json.error));
	return json.result;
}

const resource = await rpc('resources/read', { uri: resourceUri });
const iframe = document.getElementById('app') as HTMLIFrameElement;
const bridge = new AppBridge(
	null,
	{ name: 'test-host', version: '0' },
	{ serverTools: {}, openLinks: {} }
);
bridge.oncalltool = async (call) => {
	log(`panel called ${call.name}`);
	return rpc('tools/call', call);
};
bridge.oninitialized = async () => {
	log('panel initialised');
	await bridge.sendToolInput({ arguments: toolArgs });
	const result = await rpc('tools/call', { name: tool, arguments: toolArgs });
	await bridge.sendToolResult(result);
	(window as unknown as { hostReady: boolean }).hostReady = true;
};
iframe.srcdoc = resource.contents[0].text;
await new Promise((resolve) => iframe.addEventListener('load', resolve, { once: true }));
await bridge.connect(new PostMessageTransport(iframe.contentWindow!, iframe.contentWindow!));
log('bridge connected');
