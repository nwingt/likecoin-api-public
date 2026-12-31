/* eslint-disable camelcase -- OAuth request field names */
import {
  describe, it, expect, vi, beforeEach, afterEach, type MockInstance,
} from 'vitest';
import axiosist from './axiosist';
import { jwtSign } from './jwt';
import {
  authorizeAs, CLIENT_ID, CLIENT_NAME, CODE_CHALLENGE, REDIRECT_URI, VERIFIER,
} from './mcp-helpers';
import { MCP_RESOURCE_URL as RESOURCE } from '../../config/config';
import { PUBSUB_TOPIC_MISC } from '../../src/constant';
import { createAuthorizationCode } from '../../src/util/api/mcp/grant';
import publisher from '../../src/util/gcloudPub';
import { likeNFTBookUserCollection } from '../../src/util/firebase';

const WALLET = '0x1111111111111111111111111111111111111111';
const login = jwtSign({ wallet: WALLET, permissions: ['read:nftbook', 'write:nftbook'] });

let publish: MockInstance;

const postForm = (url: string, data: Record<string, string>) => axiosist.post(
  url,
  new URLSearchParams(data).toString(),
  { validateStatus: () => true, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } },
);
const refresh = (refreshToken: string) => postForm('/api/oauth/token', {
  grant_type: 'refresh_token', refresh_token: refreshToken, client_id: CLIENT_ID,
});
const revoke = (token: string) => postForm('/api/oauth/revoke', { token });
const deleteGrant = (grantId: string) => axiosist.delete(`/api/oauth/grants/${grantId}`, {
  validateStatus: () => true, headers: { Authorization: `Bearer ${login}` },
});

const events = () => publish.mock.calls
  .filter((c: any[]) => String(c[2].logType).startsWith('MCPGrant'));

function expectRevoked(grantId: string, reason: string) {
  expect(events()).toEqual([[PUBSUB_TOPIC_MISC, expect.anything(), {
    logType: 'MCPGrantRevoked', grantId, wallet: WALLET, clientId: CLIENT_ID, reason,
  }]]);
}

async function exchangeBody() {
  await likeNFTBookUserCollection.doc(WALLET).set({ isMcpBlocked: false });
  const code = await createAuthorizationCode({
    wallet: WALLET,
    clientId: CLIENT_ID,
    clientName: CLIENT_NAME,
    redirectUri: REDIRECT_URI,
    scopes: ['books:read', 'sales:read'],
    codeChallenge: CODE_CHALLENGE,
    resource: RESOURCE,
  });
  return {
    grant_type: 'authorization_code',
    code,
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    code_verifier: VERIFIER,
    resource: RESOURCE,
  };
}

beforeEach(() => {
  publish = vi.spyOn(publisher, 'publish').mockResolvedValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('MCP grant lifecycle log', () => {
  it('records the issue of a grant, then its revocation by a replayed code', async () => {
    const body = await exchangeBody();
    const issued = await postForm('/api/oauth/token', body);
    const grantId = issued.data.access_token.split('.')[0];
    expect(events()).toEqual([[PUBSUB_TOPIC_MISC, expect.anything(), {
      logType: 'MCPGrantIssued',
      grantId,
      wallet: WALLET,
      clientId: CLIENT_ID,
      scopes: ['books:read', 'sales:read'],
    }]]);

    publish.mockClear();
    expect((await postForm('/api/oauth/token', body)).status).toBe(400);
    expectRevoked(grantId, 'code_replay');

    publish.mockClear();
    await postForm('/api/oauth/token', body);
    expect(events()).toEqual([]);
  });

  it('records a tolerated retry, then the revocation by refresh token reuse', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { refreshToken, grantId } = await authorizeAs(WALLET);
    await refresh(refreshToken);
    expect(events()).toEqual([]);
    await refresh(refreshToken);
    expect(events()).toEqual([[PUBSUB_TOPIC_MISC, expect.anything(), {
      logType: 'MCPGrantRefreshRetried', grantId, wallet: WALLET, clientId: CLIENT_ID,
    }]]);
    publish.mockClear();
    vi.advanceTimersByTime(31_000);
    expect((await refresh(refreshToken)).status).toBe(400);
    expectRevoked(grantId, 'refresh_reuse');
  });

  it('records a revocation through the revocation endpoint once', async () => {
    const { refreshToken, grantId } = await authorizeAs(WALLET);
    await revoke(refreshToken);
    await revoke(refreshToken);
    await revoke('unknown');
    expectRevoked(grantId, 'token_revocation');
  });

  it('records a revocation by the publisher once', async () => {
    const { grantId } = await authorizeAs(WALLET);
    expect((await deleteGrant(grantId)).status).toBe(204);
    expect((await deleteGrant(grantId)).status).toBe(204);
    expectRevoked(grantId, 'user');
  });

  it('does not fail a request when publishing fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    publish.mockRejectedValue(new Error('PUBSUB_DOWN'));
    const issued = await postForm('/api/oauth/token', await exchangeBody());
    expect(issued.status).toBe(200);
    expect((await revoke(issued.data.refresh_token)).status).toBe(200);
    expect(log).toHaveBeenCalledTimes(2);
  });
});
