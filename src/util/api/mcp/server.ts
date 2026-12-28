import type { Request } from 'express';
import { toWebRequest } from '@modelcontextprotocol/node';
import {
  createMcpHandler, ProtocolError, ProtocolErrorCode, Server, type Tool,
} from '@modelcontextprotocol/server';
import * as z from 'zod-v4';
import { ValidationError } from '../../ValidationError';
import { getBearerChallenge } from './challenge';
import type { McpGrantContext } from './grant';
import { MCP_TOOLS } from './tools';

function toolResult(text: string, isError?: boolean) {
  return { content: [{ type: 'text' as const, text }], ...(isError ? { isError } : {}) };
}

async function callTool(ctx: McpGrantContext, name: string, args: unknown) {
  const tool = MCP_TOOLS.find((t) => t.name === name && ctx.scopes.includes(t.scope));
  if (!tool) throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Tool ${name} not found`);
  const input = tool.inputSchema.safeParse(args ?? {});
  if (!input.success) {
    return toolResult(`INVALID_ARGUMENTS\n${z.prettifyError(input.error)}`, true);
  }
  try {
    return toolResult(JSON.stringify(await tool.handler(ctx, input.data) ?? null));
  } catch (err) {
    if (err instanceof ValidationError) return toolResult(err.message, true);
    throw err;
  }
}

// The SDK sends a thrown error's message to the client, so only protocol errors pass.
async function maskErrors<T>(run: () => T | Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof ProtocolError) throw err;
    // eslint-disable-next-line no-console
    console.error(err);
    throw new ProtocolError(ProtocolErrorCode.InternalError, 'Internal error');
  }
}

function listTools(ctx: McpGrantContext) {
  return {
    tools: MCP_TOOLS
      .filter((tool) => ctx.scopes.includes(tool.scope))
      .map(({ name, description, inputSchema }) => ({
        name,
        description,
        // MCP requires an object type at the root, which unions do not emit.
        inputSchema: {
          ...z.toJSONSchema(inputSchema, { io: 'input' }),
          type: 'object',
        } as Tool['inputSchema'],
      })),
  };
}

// The low-level Server, since McpServer reports any thrown message to the client.
function createServer(ctx: McpGrantContext): Server {
  const server = new Server(
    { name: '3ook.com publishing', version: '1.0.0' },
    { capabilities: { tools: {} } },
  );
  server.setRequestHandler('tools/list', () => maskErrors(() => listTools(ctx)));
  server.setRequestHandler('tools/call', ({ params }) => (
    maskErrors(() => callTool(ctx, params.name, params.arguments))
  ));
  return server;
}

// Checked ahead of the SDK, as an HTTP 403 is what makes clients ask for more scopes.
function getMissingScope(ctx: McpGrantContext, body: unknown): string | undefined {
  const { method, params } = (body || {}) as { method?: unknown; params?: { name?: unknown } };
  if (method !== 'tools/call') return undefined;
  const tool = MCP_TOOLS.find((t) => t.name === params?.name);
  return tool && !ctx.scopes.includes(tool.scope) ? tool.scope : undefined;
}

// eslint-disable-next-line import/prefer-default-export
export async function handleMcpRequest(
  req: Request,
  ctx: McpGrantContext,
  body: unknown,
): Promise<globalThis.Response> {
  // One batch could carry many calls past the per-request rate limit.
  if (Array.isArray(body)) {
    return Response.json({
      jsonrpc: '2.0',
      id: null,
      error: { code: ProtocolErrorCode.InvalidRequest, message: 'Batch requests are not supported' },
    }, { status: 400 });
  }
  const scope = getMissingScope(ctx, body);
  if (scope) {
    return Response.json({ error: 'insufficient_scope' }, {
      status: 403,
      headers: { 'WWW-Authenticate': getBearerChallenge({ scope, error: 'insufficient_scope' }) },
    });
  }
  // Client rejections reach onerror too, so only a server error response makes one an error.
  let lastError: Error | undefined;
  const handler = createMcpHandler(() => createServer(ctx), {
    // No subscription streams, which would outlive the revocation of their token.
    maxSubscriptions: 0,
    onerror: (err) => {
      lastError = err;
      // eslint-disable-next-line no-console
      console.warn(err.message);
    },
  });
  const res = await handler.fetch(await toWebRequest(req, body), { parsedBody: body });
  // eslint-disable-next-line no-console
  if (res.status >= 500) console.error(lastError);
  return res;
}
