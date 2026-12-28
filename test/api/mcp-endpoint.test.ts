import {
  describe, it, expect, vi, beforeEach, afterEach,
} from 'vitest';
import { Server } from '@modelcontextprotocol/server';
import axiosistFor from 'axiosist';
import express from 'express';
import * as z from 'zod-v4';

import { authorizeAs, mcpPost, rpc } from './mcp-helpers';
import axiosist from './axiosist';
import { jwtSign } from './jwt';
import { oauthGrantCollection } from '../../src/util/firebase';
import { revokeGrant } from '../../src/util/api/mcp/grant';
import { MCP_TOOLS } from '../../src/util/api/mcp/tools';
import { ValidationError } from '../../src/util/ValidationError';
import mcpRouter from '../../src/routes/mcp';

vi.hoisted(() => {
  process.env.MCP_ALLOWED_ORIGINS = 'https://allowed.example, https://other.example';
});

const WALLET_A = '0x1111111111111111111111111111111111111111';
const METADATA_URL = '/.well-known/oauth-protected-resource/mcp';
const MODERN_VERSION = '2026-07-28';

const echoHandler = vi.fn();
const REAL_TOOLS = [...MCP_TOOLS];

function registerEcho() {
  MCP_TOOLS.push({
    name: 'echo',
    description: 'Echo the text back',
    scope: 'sales:read',
    inputSchema: z.object({ text: z.string().optional() }),
    handler: echoHandler,
  });
}

function modernRpc(method: string, params: Record<string, unknown>, token: string) {
  return rpc(method, {
    ...params,
    _meta: {
      'io.modelcontextprotocol/protocolVersion': MODERN_VERSION,
      'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' },
      'io.modelcontextprotocol/clientCapabilities': {},
    },
  }, token, {
    'MCP-Protocol-Version': MODERN_VERSION,
    'Mcp-Method': method,
    ...(params.name ? { 'Mcp-Name': params.name as string } : {}),
  });
}

beforeEach(() => {
  MCP_TOOLS.length = 0;
});

afterEach(() => {
  MCP_TOOLS.splice(0, MCP_TOOLS.length, ...REAL_TOOLS);
  echoHandler.mockReset();
  vi.restoreAllMocks();
});

describe('MCP endpoint authentication', () => {
  it('rejects a request without token and points at the resource metadata', async () => {
    const res = await rpc('tools/list', {});
    expect(res.status).toBe(401);
    const challenge = res.headers['www-authenticate'];
    expect(challenge).toMatch(/^Bearer resource_metadata="https:\/\//);
    expect(challenge).toContain(`${METADATA_URL}"`);
    expect(challenge).toContain('scope="books:read sales:read"');
    expect(challenge).not.toContain('error=');
  });

  it('rejects a login JWT, whether sent as header or cookie', async () => {
    const jwt = jwtSign({ wallet: WALLET_A });
    const viaHeader = await rpc('tools/list', {}, jwt);
    expect(viaHeader.status).toBe(401);
    expect(viaHeader.headers['www-authenticate']).toContain('error="invalid_token"');
    const viaCookie = await rpc('tools/list', {}, undefined, { Cookie: `likecoin_auth=${jwt}` });
    expect(viaCookie.status).toBe(401);
  });

  it.each([
    ['revoked', (grantId: string) => revokeGrant(WALLET_A, grantId)],
    ['expired', (grantId: string) => oauthGrantCollection.doc(grantId)
      .update({ accessTokenExpiresAt: Date.now() - 1 })],
    ['for another resource', (grantId: string) => oauthGrantCollection.doc(grantId)
      .update({ resource: 'https://other.example/mcp' })],
  ])('rejects a token that is %s', async (_, invalidate) => {
    const { accessToken, grantId } = await authorizeAs(WALLET_A);
    await invalidate(grantId);
    const res = await rpc('tools/list', {}, accessToken);
    expect(res.status).toBe(401);
    expect(res.headers['www-authenticate']).toContain('error="invalid_token"');
  });
});

describe('MCP endpoint transport', () => {
  it('initializes a 2025 client without a session', async () => {
    const { accessToken } = await authorizeAs(WALLET_A);
    const res = await rpc('initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'test', version: '1' },
    }, accessToken);
    expect(res.status).toBe(200);
    expect(res.data.result.protocolVersion).toBe('2025-11-25');
    expect(res.data.result.capabilities).toEqual({ tools: {} });
    expect(res.headers['mcp-session-id']).toBeUndefined();
    const list = await rpc('tools/list', {}, accessToken);
    expect(list.data.result.tools).toEqual([]);
  });

  it('serves a 2026-07-28 client', async () => {
    registerEcho();
    echoHandler.mockResolvedValue({ ok: true });
    const { accessToken } = await authorizeAs(WALLET_A, ['sales:read']);
    const discover = await modernRpc('server/discover', {}, accessToken);
    expect(discover.data.result.supportedVersions).toContain(MODERN_VERSION);
    const call = await modernRpc('tools/call', { name: 'echo', arguments: {} }, accessToken);
    expect(call.status).toBe(200);
    expect(call.data.result.content).toEqual([{ type: 'text', text: '{"ok":true}' }]);
  });

  it('refuses to open a subscription stream', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { accessToken } = await authorizeAs(WALLET_A);
    const res = await modernRpc('subscriptions/listen', { notifications: {} }, accessToken);
    expect(res.data.error.code).toBe(-32603);
  });

  it.each(['get', 'delete'] as const)('answers %s with 405', async (method) => {
    const res = await axiosist[method]('/api/mcp').catch((e) => e.response);
    expect(res.status).toBe(405);
    expect(res.headers.allow).toBe('POST');
  });

  it('only accepts listed origins', async () => {
    const { accessToken } = await authorizeAs(WALLET_A);
    const rejected = await rpc('tools/list', {}, accessToken, { Origin: 'https://evil.example' });
    expect(rejected.status).toBe(403);
    const allowed = await rpc('tools/list', {}, accessToken, { Origin: 'https://other.example' });
    expect(allowed.status).toBe(200);
  });

  it('lets an allowed web page read the authentication challenge', async () => {
    const res = await rpc('tools/list', {}, undefined, { Origin: 'https://allowed.example' });
    expect(res.status).toBe(401);
    expect(res.headers['access-control-expose-headers']).toContain('WWW-Authenticate');
    const rejected = await rpc('tools/list', {}, undefined, { Origin: 'https://evil.example' });
    expect(rejected.headers['access-control-expose-headers']).toBeUndefined();
  });

  it.each([
    ['only express.json', [express.json()]],
    ['no body parser', []],
  ])('refuses a batch with a malformed content type, with %s', async (_, parsers) => {
    const app = express();
    parsers.forEach((parser) => app.use(parser));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    app.use('/mcp', mcpRouter);
    const { accessToken } = await authorizeAs(WALLET_A);
    const res = await axiosistFor(app).post('/mcp', Buffer.from(JSON.stringify([
      { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    ])), {
      validateStatus: () => true,
      headers: {
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json;;',
      },
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(res.data)).not.toContain('"result"');
  });

  it('answers malformed messages with a JSON-RPC error', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { accessToken } = await authorizeAs(WALLET_A);
    const res = await mcpPost({ foo: 'bar' }, accessToken);
    expect(res.status).toBe(400);
    expect(res.data.error.code).toEqual(expect.any(Number));
    // A client rejection is not logged as an error.
    expect(warn).toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
    const broken = await mcpPost('{"jsonrpc":', accessToken, { 'Content-Type': 'application/json' });
    expect(broken.status).toBe(400);
  });

  it('logs a serving failure without sending its details', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { accessToken } = await authorizeAs(WALLET_A);
    const failure = new Error('firestore secret path');
    vi.spyOn(Server.prototype, 'setRequestHandler').mockImplementation(() => { throw failure; });
    const res = await rpc('tools/list', {}, accessToken);
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.data)).not.toContain('secret');
    expect(log).toHaveBeenCalledWith(failure);
  });

  it('refuses batches, which would slip past the rate limit', async () => {
    const { accessToken } = await authorizeAs(WALLET_A);
    const res = await mcpPost([{ jsonrpc: '2.0', id: 1, method: 'tools/list' }], accessToken);
    expect(res.status).toBe(400);
    expect(res.data.error.code).toBe(-32600);
  });
});

describe('MCP tool dispatch', () => {
  it('only lists tools covered by the scopes', async () => {
    registerEcho();
    const books = await authorizeAs(WALLET_A, ['books:read']);
    const hidden = await rpc('tools/list', {}, books.accessToken);
    expect(hidden.data.result.tools).toEqual([]);
    const sales = await authorizeAs(WALLET_A, ['sales:read']);
    const listed = await rpc('tools/list', {}, sales.accessToken);
    expect(listed.data.result.tools).toEqual([{
      name: 'echo',
      description: 'Echo the text back',
      annotations: { readOnlyHint: true, openWorldHint: false },
      inputSchema: expect.objectContaining({
        type: 'object',
        properties: { text: { type: 'string' } },
      }),
    }]);
  });

  it('answers a call lacking the scope with insufficient_scope', async () => {
    registerEcho();
    const { accessToken } = await authorizeAs(WALLET_A, ['books:read']);
    const res = await rpc('tools/call', { name: 'echo', arguments: {} }, accessToken);
    expect(res.status).toBe(403);
    expect(res.headers['www-authenticate']).toContain('error="insufficient_scope"');
    expect(res.headers['www-authenticate']).toContain('scope="sales:read"');
    expect(res.headers['www-authenticate']).toContain(METADATA_URL);
    expect(echoHandler).not.toHaveBeenCalled();
  });

  it('passes the grant context and parsed input to the tool', async () => {
    registerEcho();
    echoHandler.mockResolvedValue({ echoed: 'hi' });
    const { accessToken, grantId } = await authorizeAs(WALLET_A, ['sales:read']);
    const res = await rpc('tools/call', { name: 'echo', arguments: { text: 'hi', extra: 1 } }, accessToken);
    expect(res.data.result.content).toEqual([{ type: 'text', text: '{"echoed":"hi"}' }]);
    expect(echoHandler).toHaveBeenCalledWith(
      expect.objectContaining({ grantId, wallet: WALLET_A, scopes: ['sales:read'] }),
      { text: 'hi' },
    );
  });

  it('reports invalid arguments as a tool error', async () => {
    registerEcho();
    const { accessToken } = await authorizeAs(WALLET_A, ['sales:read']);
    const res = await rpc('tools/call', { name: 'echo', arguments: { text: 123 } }, accessToken);
    expect(res.status).toBe(200);
    expect(res.data.result.isError).toBe(true);
    expect(echoHandler).not.toHaveBeenCalled();
  });

  it('reports a ValidationError as a tool error with its code', async () => {
    registerEcho();
    echoHandler.mockRejectedValue(new ValidationError('NOT_OWNER_OF_NFT_CLASS', 403));
    const { accessToken } = await authorizeAs(WALLET_A, ['sales:read']);
    const res = await rpc('tools/call', { name: 'echo' }, accessToken);
    expect(res.data.result).toEqual({
      content: [{ type: 'text', text: 'NOT_OWNER_OF_NFT_CLASS' }],
      isError: true,
    });
  });

  it('hides the details of an unexpected error', async () => {
    registerEcho();
    echoHandler.mockRejectedValue(new Error('firestore secret path'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { accessToken } = await authorizeAs(WALLET_A, ['sales:read']);
    const res = await rpc('tools/call', { name: 'echo' }, accessToken);
    expect(res.data.error).toEqual({ code: -32603, message: 'Internal error' });
    expect(JSON.stringify(res.data)).not.toContain('secret');
    expect(log).toHaveBeenCalled();
  });

  it.each([
    ['tools/list', z.date(), {}],
    ['tools/call', z.object({ text: z.string().transform(() => { throw new Error('secret'); }) }), {
      name: 'broken', arguments: { text: 'x' },
    }],
  ])('hides an error thrown by a schema in %s', async (method, inputSchema, params) => {
    MCP_TOOLS.push({
      name: 'broken', description: 'Broken', scope: 'books:read', inputSchema, handler: echoHandler,
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { accessToken } = await authorizeAs(WALLET_A);
    const res = await rpc(method, params, accessToken);
    expect(res.data.error).toEqual({ code: -32603, message: 'Internal error' });
    expect(log).toHaveBeenCalled();
  });

  it('can convert the input schema of every registered tool', () => {
    REAL_TOOLS.forEach(({ inputSchema }) => {
      expect(() => z.toJSONSchema(inputSchema, { io: 'input' })).not.toThrow();
    });
  });

  it('rejects an unknown tool', async () => {
    const { accessToken } = await authorizeAs(WALLET_A);
    const res = await rpc('tools/call', { name: 'nope' }, accessToken);
    expect(res.data.error.code).toBe(-32602);
  });
});
