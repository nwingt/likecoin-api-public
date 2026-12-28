import type { Request } from 'express';
import {
  createMcpHandler, ProtocolError, ProtocolErrorCode, Server, type Tool,
} from '@modelcontextprotocol/server';
import * as z from 'zod-v4';
import { ValidationError } from '../../ValidationError';
import { publishToolCallAudit } from './audit';
import { getBearerChallenge } from './challenge';
import type { McpGrantContext } from './grant';
import {
  canUseTool, findTool, MCP_TOOLS, type McpTool,
} from './tools';

function toolResult(text: string, isError?: boolean) {
  return { content: [{ type: 'text' as const, text }], ...(isError ? { isError } : {}) };
}

async function callTool(req: Request, ctx: McpGrantContext, name: string, args: unknown) {
  const startedAt = Date.now();
  // Stands for anything thrown, which the caller masks.
  let outcome = 'INTERNAL_ERROR';
  try {
    const tool = findTool(name);
    if (!tool || !canUseTool(ctx, tool)) {
      outcome = 'TOOL_NOT_FOUND';
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Tool ${name} not found`);
    }
    const input = tool.inputSchema.safeParse(args ?? {});
    if (!input.success) {
      outcome = 'INVALID_ARGUMENTS';
      return toolResult(`INVALID_ARGUMENTS\n${z.prettifyError(input.error)}`, true);
    }
    const result = toolResult(JSON.stringify(await tool.handler(ctx, input.data) ?? null));
    outcome = 'success';
    return result;
  } catch (err) {
    if (!(err instanceof ValidationError)) throw err;
    outcome = err.message;
    return toolResult(err.message, true);
  } finally {
    publishToolCallAudit(req, ctx, {
      name, args, outcome, startedAt,
    });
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

const inputSchemaCache = new WeakMap<McpTool<any>, Tool['inputSchema']>();

function getInputSchema(tool: McpTool<any>): Tool['inputSchema'] {
  let schema = inputSchemaCache.get(tool);
  if (!schema) {
    // MCP requires an object type at the root, which unions do not emit.
    schema = {
      ...z.toJSONSchema(tool.inputSchema, { io: 'input' }),
      type: 'object',
    } as Tool['inputSchema'];
    inputSchemaCache.set(tool, schema);
  }
  return schema;
}

// Every registered tool only reads, so a tool which writes must not inherit these.
const READ_ONLY_ANNOTATIONS = { readOnlyHint: true, openWorldHint: false };

function listTools(ctx: McpGrantContext) {
  return {
    tools: MCP_TOOLS
      .filter((tool) => canUseTool(ctx, tool))
      .map((tool) => ({
        name: tool.name,
        description: tool.description,
        inputSchema: getInputSchema(tool),
        annotations: READ_ONLY_ANNOTATIONS,
      })),
  };
}

// The low-level Server, since McpServer reports any thrown message to the client.
function createServer(req: Request, ctx: McpGrantContext): Server {
  const server = new Server(
    { name: '3ook.com publishing', version: '1.0.0' },
    { capabilities: { tools: {} } },
  );
  server.setRequestHandler('tools/list', () => maskErrors(() => listTools(ctx)));
  server.setRequestHandler('tools/call', ({ params }) => (
    maskErrors(() => callTool(req, ctx, params.name, params.arguments))
  ));
  return server;
}

function getToolCallParams(body: unknown): { name?: unknown; arguments?: unknown } | undefined {
  const { method, params } = (body || {}) as { method?: unknown; params?: object };
  return method === 'tools/call' ? params || {} : undefined;
}

// The SDK rejects these before the tool call handler runs.
function isMalformedToolCall({ name, arguments: args }: { name?: unknown; arguments?: unknown }) {
  return (
    typeof name !== 'string'
    || (args !== undefined && (!args || typeof args !== 'object' || Array.isArray(args)))
  );
}

// Checked ahead of the SDK, as an HTTP 403 is what makes clients ask for more scopes.
function getMissingScope(ctx: McpGrantContext, name: unknown): string | undefined {
  const tool = findTool(name);
  return tool && !canUseTool(ctx, tool) ? tool.scope : undefined;
}

// eslint-disable-next-line import/prefer-default-export
export async function handleMcpRequest(
  req: Request,
  ctx: McpGrantContext,
  body: unknown,
  webRequest: globalThis.Request,
): Promise<globalThis.Response> {
  // One batch could carry many calls past the per-request rate limit.
  if (Array.isArray(body)) {
    return Response.json({
      jsonrpc: '2.0',
      id: null,
      error: { code: ProtocolErrorCode.InvalidRequest, message: 'Batch requests are not supported' },
    }, { status: 400 });
  }
  const call = getToolCallParams(body);
  const scope = call && getMissingScope(ctx, call.name);
  // Calls which never reach callTool are recorded here.
  if (call && (scope || isMalformedToolCall(call))) {
    publishToolCallAudit(req, ctx, {
      name: call.name,
      args: call.arguments,
      outcome: scope ? 'INSUFFICIENT_SCOPE' : 'INVALID_REQUEST',
      startedAt: Date.now(),
    });
  }
  if (scope) {
    return Response.json({ error: 'insufficient_scope' }, {
      status: 403,
      headers: { 'WWW-Authenticate': getBearerChallenge({ scope, error: 'insufficient_scope' }) },
    });
  }
  // Client rejections reach onerror too, so only a server error response makes one an error.
  let lastError: Error | undefined;
  const handler = createMcpHandler(() => createServer(req, ctx), {
    // No subscription streams, which would outlive the revocation of their token.
    maxSubscriptions: 0,
    onerror: (err) => {
      lastError = err;
      // eslint-disable-next-line no-console
      console.warn(err);
    },
  });
  const res = await handler.fetch(webRequest, { parsedBody: body });
  // eslint-disable-next-line no-console
  if (res.status >= 500) console.error(lastError);
  return res;
}
