import { mcpEndpoint, methodNotAllowed } from '#lib/server/mcp/index.ts';
import type { RequestHandler } from './$types';

/** The MCP server (Streamable HTTP, stateless). Bearer tokens only. */
export const POST: RequestHandler = ({ request, getClientAddress }) =>
	mcpEndpoint(request, { clientAddress: getClientAddress() });

export const GET: RequestHandler = () => methodNotAllowed();
export const DELETE: RequestHandler = () => methodNotAllowed();
