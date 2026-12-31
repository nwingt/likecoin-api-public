import crypto from 'crypto';
import { MCP_RESOURCE_URL } from '../../config/config';
import { likeNFTBookCollection, likeNFTBookUserCollection } from '../../src/util/firebase';
import { createAuthorizationCode, exchangeAuthorizationCode } from '../../src/util/api/mcp/grant';
import type { McpScope } from '../../src/util/api/mcp/scopes';
import { makeTimestampFromMillis as ts } from '../stub/firebase';
import axiosist from './axiosist';

export const CLIENT_ID = 'https://client.example/meta.json';
export const CLIENT_NAME = 'Agent';
export const REDIRECT_URI = 'https://client.example/cb';
export const VERIFIER = 'test-code-verifier-0123456789-abcdefghijklmnopq';
export const CODE_CHALLENGE = crypto.createHash('sha256').update(VERIFIER).digest('base64url');

export const BOOK_TIMESTAMP = 1_700_000_000_000;

export async function makeNFTBookStub(classId: string, overrides: Record<string, unknown> = {}) {
  await likeNFTBookCollection.doc(classId).set({
    classId,
    ownerWallet: 'wallet1',
    prices: [],
    timestamp: ts(BOOK_TIMESTAMP),
    ...overrides,
  } as any);
}

// Also enables MCP for the wallet, since grants cannot be issued otherwise.
export async function authorizeAs(
  wallet: string,
  scopes: McpScope[] = ['books:read'],
): Promise<{ accessToken: string; refreshToken: string; grantId: string }> {
  await likeNFTBookUserCollection.doc(wallet).set({ isMcpBlocked: false }, { merge: true });
  const code = await createAuthorizationCode({
    wallet,
    clientId: CLIENT_ID,
    clientName: CLIENT_NAME,
    redirectUri: REDIRECT_URI,
    scopes,
    codeChallenge: CODE_CHALLENGE,
    resource: MCP_RESOURCE_URL,
  });
  const tokens = await exchangeAuthorizationCode({
    code,
    clientId: CLIENT_ID,
    redirectUri: REDIRECT_URI,
    codeVerifier: VERIFIER,
    resource: MCP_RESOURCE_URL,
  });
  return {
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    grantId: tokens.access_token.split('.')[0],
  };
}

// 2025-era clients are answered over SSE, so the single event is unwrapped into res.data.
export async function mcpPost(body: unknown, token?: string, headers: Record<string, string> = {}) {
  const res = await axiosist.post('/api/mcp', body, {
    headers: {
      Accept: 'application/json, text/event-stream',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
  }).catch((e) => e.response);
  if (String(res.headers['content-type']).startsWith('text/event-stream')) {
    res.data = JSON.parse(/^data: (.*)$/m.exec(res.data)![1]);
  }
  return res;
}

export function rpc(
  method: string,
  params: Record<string, unknown>,
  token?: string,
  headers: Record<string, string> = {},
) {
  return mcpPost({
    jsonrpc: '2.0', id: 1, method, params,
  }, token, headers);
}
