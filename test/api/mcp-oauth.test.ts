/* eslint-disable camelcase -- OAuth request field names */
import {
  describe, it, expect, vi, beforeEach,
} from 'vitest';
import axiosist from './axiosist';
import { jwtSign } from './jwt';
import {
  authorizeAs, CLIENT_ID, CODE_CHALLENGE, REDIRECT_URI, VERIFIER,
} from './mcp-helpers';
import { MCP_OAUTH_AUTHORIZE_URL, MCP_RESOURCE_URL as RESOURCE } from '../../config/config';
import {
  likeNFTBookUserCollection, oAuthClientCollection, mcpCodeCollection, mcpGrantCollection,
} from '../../src/util/firebase';
import { getProviderJWTSecret, jwtSignForAZP } from '../../src/util/jwt';
import { verifyAccessToken } from '../../src/util/api/mcp/grant';
import { resolveClient } from '../../src/util/api/mcp/client';
import { ValidationError } from '../../src/util/ValidationError';

vi.mock('../../src/util/api/mcp/client', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../src/util/api/mcp/client')>(),
  resolveClient: vi.fn(),
}));

const WALLET_A = '0x1111111111111111111111111111111111111111';
const WALLET_B = '0x2222222222222222222222222222222222222222';
const PERMISSIONS = ['read:nftbook', 'write:nftbook'];

const loginA = jwtSign({ wallet: WALLET_A, permissions: PERMISSIONS });
const loginB = jwtSign({ wallet: WALLET_B, permissions: PERMISSIONS });

const target = { client_id: CLIENT_ID, redirect_uri: REDIRECT_URI };
const authorizeBody = { ...target, scope: 'books:read', resource: RESOURCE };
const pkce = { code_challenge: CODE_CHALLENGE, code_challenge_method: 'S256' };
const codeExchange = {
  ...target, grant_type: 'authorization_code', code_verifier: VERIFIER, resource: RESOURCE,
};

const config = (token?: string) => ({
  validateStatus: () => true,
  headers: token ? { Authorization: `Bearer ${token}` } : {},
});
const get = (url: string, token?: string) => axiosist.get(url, config(token));
const post = (url: string, data: unknown, token?: string) => (
  axiosist.post(url, data, config(token))
);
const del = (url: string, token?: string) => axiosist.delete(url, config(token));
const postForm = (url: string, data: Record<string, string>) => axiosist.post(
  url,
  new URLSearchParams(data).toString(),
  { validateStatus: () => true, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } },
);

const approve = (over = {}) => post(
  '/api/oauth/authorize/approve',
  { ...authorizeBody, ...pkce, ...over },
  loginA,
);

async function getIssuer(): Promise<string> {
  return (await get('/api/.well-known/oauth-authorization-server')).data.issuer;
}

describe('MCP OAuth routes', () => {
  beforeEach(async () => {
    vi.mocked(resolveClient).mockReset().mockResolvedValue({
      clientId: CLIENT_ID, clientName: 'Agent', redirectUris: [REDIRECT_URI],
    });
    await likeNFTBookUserCollection.doc(WALLET_A).set({ isMcpBlocked: false });
  });

  it('serves protected resource metadata naming this server and its authorization server', async () => {
    const issuer = await getIssuer();
    for (const path of ['/api/.well-known/oauth-protected-resource', '/api/.well-known/oauth-protected-resource/mcp']) {
      const res = await get(path);
      expect(res.data).toEqual({
        resource: RESOURCE,
        authorization_servers: [issuer],
        scopes_supported: ['books:read', 'sales:read'],
        bearer_methods_supported: ['header'],
      });
    }
  });

  it('serves authorization server metadata with S256, CIMD and iss, and no dynamic registration', async () => {
    const { data } = await get('/api/.well-known/oauth-authorization-server');
    expect(data.issuer).toMatch(/^https:\/\/api\.[^/]+$/);
    expect(data).toEqual({
      issuer: data.issuer,
      authorization_endpoint: MCP_OAUTH_AUTHORIZE_URL,
      token_endpoint: `${data.issuer}/oauth/token`,
      revocation_endpoint: `${data.issuer}/oauth/revoke`,
      scopes_supported: ['books:read', 'sales:read'],
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      revocation_endpoint_auth_methods_supported: ['none'],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    });
  });

  it('completes the flow: preview, approve, token, refresh', async () => {
    const preview = await post('/api/oauth/authorize/preview', authorizeBody, loginA);
    expect(preview.data).toEqual({
      clientName: 'Agent', clientHost: 'client.example', scopes: ['books:read'], isEnabled: true,
    });
    const approved = await approve({ state: 'xyz' });
    const redirect = new URL(approved.data.redirectTo);
    expect(redirect.origin + redirect.pathname).toBe(REDIRECT_URI);
    expect(redirect.searchParams.get('state')).toBe('xyz');
    expect(redirect.searchParams.get('iss')).toBe(await getIssuer());

    const token = await postForm('/api/oauth/token', {
      ...codeExchange, code: redirect.searchParams.get('code') as string,
    });
    expect(token.status).toBe(200);
    expect(token.headers['cache-control']).toBe('no-store');
    expect(token.data).toMatchObject({ token_type: 'Bearer', scope: 'books:read' });
    const refreshBody = {
      grant_type: 'refresh_token', refresh_token: token.data.refresh_token, client_id: CLIENT_ID,
    };
    const refreshed = await postForm('/api/oauth/token', refreshBody);
    expect(refreshed.status).toBe(200);
    expect(refreshed.data.access_token).not.toBe(token.data.access_token);

    const reused = await postForm('/api/oauth/token', refreshBody);
    expect(reused.status).toBe(400);
    expect(reused.data).toEqual({ error: 'invalid_grant' });
  });

  it('returns a redirect with access_denied and iss on deny', async () => {
    const res = await post('/api/oauth/authorize/deny', { ...target, state: 'xyz' }, loginA);
    const redirect = new URL(res.data.redirectTo);
    expect(redirect.origin + redirect.pathname).toBe(REDIRECT_URI);
    expect(Object.fromEntries(redirect.searchParams)).toEqual({
      error: 'access_denied', state: 'xyz', iss: await getIssuer(),
    });
  });

  it('refuses approval without a login, or with a read-only login token', async () => {
    expect((await post('/api/oauth/authorize/approve', { ...authorizeBody, ...pkce })).status).toBe(401);
    const readOnly = jwtSign({ wallet: WALLET_A, permissions: ['read:nftbook'] });
    const res = await post('/api/oauth/authorize/approve', { ...authorizeBody, ...pkce }, readOnly);
    expect(res.status).toBe(403);
  });

  it('returns WALLET_NOT_SET for a login token without a wallet', async () => {
    const noWallet = jwtSign({ user: 'testing', permissions: PERMISSIONS });
    const res = await post('/api/oauth/authorize/approve', { ...authorizeBody, ...pkce }, noWallet);
    expect(res.status).toBe(403);
    expect(res.data).toBe('WALLET_NOT_SET');
    expect((await get('/api/oauth/grants', noWallet)).status).toBe(403);
  });

  it('refuses a blocked wallet before fetching client metadata', async () => {
    await likeNFTBookUserCollection.doc(WALLET_B).set({ isMcpBlocked: true });
    for (const res of [
      await post('/api/oauth/authorize/preview', authorizeBody, loginB),
      await post('/api/oauth/authorize/approve', { ...authorizeBody, ...pkce }, loginB),
      await post('/api/oauth/authorize/deny', target, loginB),
    ]) {
      expect(res.status).toBe(403);
      expect(res.data).toBe('MCP_NOT_ENABLED');
    }
    expect(resolveClient).not.toHaveBeenCalled();
  });

  it('returns an error instead of a redirect for a mismatched redirect_uri', async () => {
    const evil = { redirect_uri: 'https://evil.example/cb' };
    for (const res of [
      await approve(evil),
      await post('/api/oauth/authorize/preview', { ...authorizeBody, ...evil }, loginA),
      await post('/api/oauth/authorize/deny', { ...target, ...evil }, loginA),
    ]) {
      expect(res.status).toBe(400);
      expect(res.data).toBe('INVALID_REDIRECT_URI');
      expect(res.headers.location).toBeUndefined();
    }
  });

  it('builds no redirect when the client cannot be resolved', async () => {
    vi.mocked(resolveClient).mockRejectedValue(new ValidationError('INVALID_CLIENT', 400));
    for (const res of [await approve(), await post('/api/oauth/authorize/deny', target, loginA)]) {
      expect(res.status).toBe(400);
      expect(res.data).toBe('INVALID_CLIENT');
      expect(res.headers.location).toBeUndefined();
    }
  });

  it('rejects an invalid resource, scope or PKCE', async () => {
    for (const [over, error] of [
      [{ resource: 'https://other.example/mcp' }, 'INVALID_TARGET'],
      [{ resource: undefined }, 'INVALID_REQUEST'],
      [{ scope: 'books:publish' }, 'INVALID_SCOPE'],
      [{ scope: undefined }, 'INVALID_SCOPE'],
      [{ code_challenge_method: 'plain' }, 'INVALID_REQUEST'],
      [{ code_challenge_method: undefined }, 'INVALID_REQUEST'],
      [{ code_challenge: '' }, 'INVALID_REQUEST'],
      [{ code_challenge: undefined }, 'INVALID_REQUEST'],
    ] as const) {
      const res = await approve(over);
      expect(res.status).toBe(400);
      expect(res.data).toBe(error);
    }
  });

  it('answers token errors in the OAuth format', async () => {
    const res = await postForm('/api/oauth/token', { ...codeExchange, code: 'nope' });
    expect(res.status).toBe(400);
    expect(res.data).toEqual({ error: 'invalid_grant' });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('returns invalid_request when the token endpoint misses a field', async () => {
    const full: Record<string, string> = { ...codeExchange, code: 'nope' };
    for (const field of Object.keys(full)) {
      const body = { ...full };
      delete body[field];
      const res = await postForm('/api/oauth/token', body);
      expect(res.status).toBe(400);
      expect(res.data).toEqual({ error: 'invalid_request' });
    }
    const refresh = await postForm('/api/oauth/token', { grant_type: 'refresh_token', client_id: CLIENT_ID });
    expect(refresh.data).toEqual({ error: 'invalid_request' });
  });

  it('rejects a wrong resource and an unsupported grant_type at the token endpoint', async () => {
    const approved = await approve();
    const code = new URL(approved.data.redirectTo).searchParams.get('code') as string;
    const resource = 'https://other.example/mcp';
    expect((await postForm('/api/oauth/token', { ...codeExchange, code, resource })).data)
      .toEqual({ error: 'invalid_target' });
    expect((await postForm('/api/oauth/token', {
      grant_type: 'refresh_token', refresh_token: 'x', client_id: CLIENT_ID, resource,
    })).data).toEqual({ error: 'invalid_target' });
    expect((await postForm('/api/oauth/token', { grant_type: 'password' })).data)
      .toEqual({ error: 'unsupported_grant_type' });
    // A rejected request must not have used up the code.
    expect((await postForm('/api/oauth/token', { ...codeExchange, code })).status).toBe(200);
  });

  it.each([
    ['JSON', 'application/json', (b: object) => JSON.stringify(b)],
    ['malformed JSON', 'application/json', (b: object) => JSON.stringify(b).slice(0, -1)],
    ['JSON with a malformed content type', 'application/json;;', (b: object) => JSON.stringify(b)],
    ['plain text', 'text/plain', (b: object) => String(new URLSearchParams(b as Record<string, string>))],
  ])('rejects %s at the token and revoke endpoints without logging it', async (_, type, encode) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { accessToken, refreshToken } = await authorizeAs(WALLET_A);
    for (const [url, body] of [
      ['/api/oauth/token', { grant_type: 'refresh_token', refresh_token: refreshToken, client_id: CLIENT_ID }],
      ['/api/oauth/revoke', { token: refreshToken }],
    ] as const) {
      const res = await axiosist.post(url, Buffer.from(encode(body)), {
        validateStatus: () => true, headers: { 'Content-Type': type },
      });
      expect(res.status).toBe(400);
      expect(res.data).toEqual({ error: 'invalid_request' });
    }
    expect(await verifyAccessToken(accessToken)).not.toBeNull();
    expect(JSON.stringify(log.mock.calls)).not.toContain(refreshToken.slice(0, 20));
    log.mockRestore();
  });

  it('accepts a login only from the Authorization header on consent and grant endpoints', async () => {
    const { accessToken, grantId } = await authorizeAs(WALLET_A);
    const attempts = [
      { headers: { Cookie: `likecoin_auth=${loginA}` }, query: '' },
      { headers: {}, query: `?access_token=${loginA}` },
    ];
    for (const { headers, query } of attempts) {
      const options = { validateStatus: () => true, headers };
      for (const res of [
        await axiosist.post(`/api/oauth/authorize/preview${query}`, authorizeBody, options),
        await axiosist.post(`/api/oauth/authorize/approve${query}`, { ...authorizeBody, ...pkce }, options),
        await axiosist.post(`/api/oauth/authorize/deny${query}`, target, options),
        await axiosist.get(`/api/oauth/grants${query}`, options),
        await axiosist.delete(`/api/oauth/grants/${grantId}${query}`, options),
      ]) {
        expect(res.status).toBe(401);
        expect(res.data).toBe('LOGIN_NEEDED');
      }
    }
    expect(await verifyAccessToken(accessToken)).not.toBeNull();
  });

  it('lets a publisher list and revoke their own grants, not those of others', async () => {
    const { accessToken } = await authorizeAs(WALLET_A);
    const list = await get('/api/oauth/grants', loginA);
    expect(list.data.grants).toHaveLength(1);
    expect(list.data.grants[0]).toMatchObject({ clientName: 'Agent', scopes: ['books:read'] });
    expect((await del(`/api/oauth/grants/${list.data.grants[0].id}`, loginB)).status).toBe(404);
    expect((await del(`/api/oauth/grants/${list.data.grants[0].id}`, loginA)).status).toBe(204);
    expect(await verifyAccessToken(accessToken)).toBeNull();
  });

  it('refuses a third-party azp login token for approval, listing and revocation', async () => {
    const azp = 'third-party-app';
    await oAuthClientCollection.doc(azp).set({ secret: 'third-party-secret' } as any);
    const { token } = jwtSignForAZP(
      { wallet: WALLET_A, permissions: PERMISSIONS },
      getProviderJWTSecret('third-party-secret'),
      { azp },
    );
    const { accessToken, grantId } = await authorizeAs(WALLET_A);
    const countDocs = async () => [
      (await mcpCodeCollection.where('wallet', '==', WALLET_A).get()).size,
      (await mcpGrantCollection.where('wallet', '==', WALLET_A).get()).size,
    ];
    const before = await countDocs();
    for (const res of [
      await post('/api/oauth/authorize/preview', authorizeBody, token),
      await post('/api/oauth/authorize/approve', { ...authorizeBody, ...pkce }, token),
      await post('/api/oauth/authorize/deny', target, token),
      await get('/api/oauth/grants', token),
      await del(`/api/oauth/grants/${grantId}`, token),
    ]) {
      expect(res.status).toBe(403);
      expect(res.data).toBe('OAUTH_FIRST_PARTY_ONLY');
    }
    expect(await countDocs()).toEqual(before);
    expect(await verifyAccessToken(accessToken)).not.toBeNull();
  });

  it('revokes a token at the revoke endpoint, answering 200 for an unknown one too', async () => {
    const { accessToken, refreshToken } = await authorizeAs(WALLET_A);
    expect((await postForm('/api/oauth/revoke', { token: 'unknown' })).status).toBe(200);
    expect((await postForm('/api/oauth/revoke', { token: refreshToken })).status).toBe(200);
    expect(await verifyAccessToken(accessToken)).toBeNull();
    const missing = await postForm('/api/oauth/revoke', {});
    expect(missing.status).toBe(400);
    expect(missing.data).toEqual({ error: 'invalid_request' });
  });
});
