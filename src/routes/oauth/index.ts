import express, {
  Router, type Request, type Response, type NextFunction,
} from 'express';
import RateLimit from 'express-rate-limit';
import { MCP_OAUTH_ISSUER, TEST_MODE } from '../../constant';
import { jwtAuth } from '../../middleware/jwt';
import { resolveClient, assertRedirectUri, type McpClientInfo } from '../../util/api/mcp/client';
import {
  createAuthorizationCode,
  exchangeAuthorizationCode,
  refreshGrant,
  revokeToken,
  listGrants,
  revokeGrant,
  assertMcpEnabled,
} from '../../util/api/mcp/grant';
import {
  getCredentialKey, getIpKey, getTokenCredential, getWalletKey,
} from '../../util/api/mcp/rateLimit';
import { parseScope } from '../../util/api/mcp/scopes';
import {
  ApproveBodySchema,
  DenyBodySchema,
  PreviewBodySchema,
  RevokeBodySchema,
  TokenBodySchema,
  parseRequest,
} from '../../util/api/mcp/schemas';
import { ValidationError } from '../../util/ValidationError';
import { MCP_RESOURCE_URL } from '../../../config/config';

const router = Router();

const createLimiter = (
  limit: number,
  getKey: (req: Request) => string | undefined,
) => RateLimit({
  windowMs: 60 * 1000,
  max: TEST_MODE ? Number.MAX_SAFE_INTEGER : limit,
  message: { error: 'TOO_MANY_REQUESTS' },
  skip: (req) => !getKey(req),
  keyGenerator: (req) => getKey(req) as string,
});

// Wallets are free to create, so the IP cap bounds the outbound client lookups of one caller.
const authorizeLimiters = [createLimiter(30, getWalletKey), createLimiter(90, getIpKey)];

// Hosted clients share server IPs, so the tight limit is per credential and the IP one is loose.
const tokenIpLimiter = createLimiter(600, getIpKey);
const tokenCredentialLimiter = createLimiter(
  10,
  (req) => getCredentialKey(getTokenCredential(req.body)),
);
const revokeIpLimiter = createLimiter(600, getIpKey);
const revokeCredentialLimiter = createLimiter(10, (req) => getCredentialKey(req.body?.token));

const parseForm = express.urlencoded({ extended: false });

const OAUTH_ERRORS: Record<string, string> = {
  INVALID_GRANT: 'invalid_grant',
  // The publisher lost access after authorizing, so the grant is no longer usable.
  MCP_NOT_ENABLED: 'invalid_grant',
  INVALID_TARGET: 'invalid_target',
  UNSUPPORTED_GRANT_TYPE: 'unsupported_grant_type',
};

function oauthErrorHandler(err: unknown, req: Request, res: Response, next: NextFunction): void {
  if (err instanceof ValidationError) {
    res.status(400).json({ error: OAUTH_ERRORS[err.message] || 'invalid_request' });
    return;
  }
  // body-parser errors carry a 4xx status, anything else is a genuine server error.
  const { status } = err as { status?: number };
  if (status && status < 500) {
    res.status(400).json({ error: 'invalid_request' });
    return;
  }
  next(err);
}

function noStore(req: Request, res: Response, next: NextFunction): void {
  res.set('Cache-Control', 'no-store');
  next();
}

// A third-party app's token must not mint or manage grants that outlive it.
function requireFirstParty(req: Request, res: Response, next: NextFunction): void {
  if (req.user?.azp) {
    next(new ValidationError('OAUTH_FIRST_PARTY_ONLY', 403));
    return;
  }
  next();
}

const firstPartyAuth = (permission: string) => [jwtAuth(permission), requireFirstParty];

function getWallet(req: Request): string {
  const wallet = req.user?.wallet;
  if (!wallet) throw new ValidationError('WALLET_NOT_SET', 403);
  return wallet;
}

function assertResource(resource: string): void {
  if (resource !== MCP_RESOURCE_URL) throw new ValidationError('INVALID_TARGET', 400);
}

// Nothing may be redirected to redirectUri until this has passed.
async function resolveRedirectClient(
  clientId: string,
  redirectUri: string,
): Promise<McpClientInfo> {
  const client = await resolveClient(clientId);
  assertRedirectUri(client, redirectUri);
  return client;
}

function buildRedirect(redirectUri: string, params: Record<string, string | undefined>): string {
  const url = new URL(redirectUri);
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined) url.searchParams.set(key, value);
  });
  // RFC 9207, lets the client detect a response from another authorization server.
  url.searchParams.set('iss', MCP_OAUTH_ISSUER);
  return url.toString();
}

router.post(
  '/authorize/preview',
  firstPartyAuth('read:nftbook'),
  authorizeLimiters,
  async (req, res, next) => {
    try {
      const wallet = getWallet(req);
      const body = parseRequest(PreviewBodySchema, req.body);
      assertResource(body.resource);
      const scopes = parseScope(body.scope);
      // Before the client lookup, so only enabled publishers can trigger an outbound fetch.
      await assertMcpEnabled(wallet);
      const client = await resolveRedirectClient(body.client_id, body.redirect_uri);
      res.json({
        clientName: client.clientName,
        clientHost: new URL(client.clientId).host,
        scopes,
        isEnabled: true,
      });
    } catch (err) {
      next(err);
    }
  },
);

router.post(
  '/authorize/approve',
  firstPartyAuth('write:nftbook'),
  authorizeLimiters,
  async (req, res, next) => {
    try {
      const wallet = getWallet(req);
      const body = parseRequest(ApproveBodySchema, req.body);
      assertResource(body.resource);
      const scopes = parseScope(body.scope);
      await assertMcpEnabled(wallet);
      const client = await resolveRedirectClient(body.client_id, body.redirect_uri);
      const code = await createAuthorizationCode({
        wallet,
        clientId: client.clientId,
        clientName: client.clientName,
        redirectUri: body.redirect_uri,
        scopes,
        codeChallenge: body.code_challenge,
        resource: body.resource,
      });
      res.json({ redirectTo: buildRedirect(body.redirect_uri, { code, state: body.state }) });
    } catch (err) {
      next(err);
    }
  },
);

router.post(
  '/authorize/deny',
  firstPartyAuth('read:nftbook'),
  authorizeLimiters,
  async (req, res, next) => {
    try {
      const wallet = getWallet(req);
      const body = parseRequest(DenyBodySchema, req.body);
      await assertMcpEnabled(wallet);
      await resolveRedirectClient(body.client_id, body.redirect_uri);
      res.json({
        redirectTo: buildRedirect(body.redirect_uri, { error: 'access_denied', state: body.state }),
      });
    } catch (err) {
      next(err);
    }
  },
);

router.post(
  '/token',
  noStore,
  tokenIpLimiter,
  parseForm,
  tokenCredentialLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const grantType = req.body?.grant_type;
      if (typeof grantType === 'string' && !['authorization_code', 'refresh_token'].includes(grantType)) {
        throw new ValidationError('UNSUPPORTED_GRANT_TYPE', 400);
      }
      const body = parseRequest(TokenBodySchema, req.body);
      if (body.grant_type === 'authorization_code') {
        // Checked first, so a wrong resource does not consume the code.
        assertResource(body.resource);
        res.json(await exchangeAuthorizationCode({
          code: body.code,
          clientId: body.client_id,
          redirectUri: body.redirect_uri,
          codeVerifier: body.code_verifier,
          resource: body.resource,
        }));
        return;
      }
      if (body.resource !== undefined) assertResource(body.resource);
      res.json(await refreshGrant({
        refreshToken: body.refresh_token,
        clientId: body.client_id,
      }));
    } catch (err) {
      next(err);
    }
  },
  oauthErrorHandler,
);

router.post(
  '/revoke',
  revokeIpLimiter,
  parseForm,
  revokeCredentialLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { token } = parseRequest(RevokeBodySchema, req.body);
      await revokeToken(token);
      res.sendStatus(200);
    } catch (err) {
      next(err);
    }
  },
  oauthErrorHandler,
);

router.get('/grants', firstPartyAuth('read:nftbook'), async (req, res, next) => {
  try {
    res.json({ grants: await listGrants(getWallet(req)) });
  } catch (err) {
    next(err);
  }
});

router.delete('/grants/:id', firstPartyAuth('write:nftbook'), async (req, res, next) => {
  try {
    await revokeGrant(getWallet(req), req.params.id as string);
    res.sendStatus(204);
  } catch (err) {
    next(err);
  }
});

export default router;
