import type { Request, Response, NextFunction } from 'express';
import type { z } from 'zod';
import { MCP_OAUTH_ISSUER } from '../../../constant';
import { ValidationError } from '../../ValidationError';
import { resolveClient, assertRedirectUri, type McpClientInfo } from './client';
import { MCP_RESOURCE_URL } from './config';
import {
  assertMcpAllowed,
  createAuthorizationCode,
  exchangeAuthorizationCode,
  refreshGrant,
  type OnMcpGrantEvent,
  type TokenResponse,
} from './grant';
import {
  TokenBodySchema,
  parseRequest,
  type ApproveBodySchema,
  type DenyBodySchema,
  type PreviewBodySchema,
} from './schemas';
import { parseScope, type McpScope } from './scopes';

const OAUTH_ERRORS: Record<string, string> = {
  INVALID_GRANT: 'invalid_grant',
  // The publisher lost access after authorizing, so the grant is no longer usable.
  MCP_NOT_ENABLED: 'invalid_grant',
  INVALID_TARGET: 'invalid_target',
  UNSUPPORTED_GRANT_TYPE: 'unsupported_grant_type',
};

export function oauthErrorHandler(
  err: unknown,
  req: Request,
  res: Response,
  next: NextFunction,
): void {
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

function assertResource(resource: string): void {
  if (resource !== MCP_RESOURCE_URL) throw new ValidationError('INVALID_TARGET', 400);
}

// Nothing may be redirected to redirectUri until this has passed.
async function resolveRedirectClient(
  wallet: string,
  scopes: McpScope[],
  clientId: string,
  redirectUri: string,
): Promise<McpClientInfo> {
  // Before the client lookup, so a wallet which is refused can't trigger an outbound fetch.
  await assertMcpAllowed(wallet, scopes);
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

export async function previewAuthorization(
  wallet: string,
  body: z.infer<typeof PreviewBodySchema>,
): Promise<{ clientName: string; clientHost: string; scopes: McpScope[]; isEnabled: true }> {
  assertResource(body.resource);
  const scopes = parseScope(body.scope);
  const client = await resolveRedirectClient(wallet, scopes, body.client_id, body.redirect_uri);
  return {
    clientName: client.clientName,
    clientHost: new URL(client.clientId).host,
    scopes,
    isEnabled: true,
  };
}

export async function approveAuthorization(
  wallet: string,
  body: z.infer<typeof ApproveBodySchema>,
): Promise<{ redirectTo: string }> {
  assertResource(body.resource);
  const scopes = parseScope(body.scope);
  const client = await resolveRedirectClient(wallet, scopes, body.client_id, body.redirect_uri);
  const code = await createAuthorizationCode({
    wallet,
    clientId: client.clientId,
    clientName: client.clientName,
    redirectUri: body.redirect_uri,
    scopes,
    codeChallenge: body.code_challenge,
    resource: body.resource,
  });
  return { redirectTo: buildRedirect(body.redirect_uri, { code, state: body.state }) };
}

export async function denyAuthorization(
  wallet: string,
  body: z.infer<typeof DenyBodySchema>,
): Promise<{ redirectTo: string }> {
  // Denying grants nothing, so only a blocked wallet is refused.
  await resolveRedirectClient(wallet, [], body.client_id, body.redirect_uri);
  return {
    redirectTo: buildRedirect(body.redirect_uri, { error: 'access_denied', state: body.state }),
  };
}

export async function exchangeToken(
  rawBody: Record<string, unknown> | undefined,
  onEvent?: OnMcpGrantEvent,
): Promise<TokenResponse> {
  const grantType = rawBody?.grant_type;
  if (typeof grantType === 'string' && !['authorization_code', 'refresh_token'].includes(grantType)) {
    throw new ValidationError('UNSUPPORTED_GRANT_TYPE', 400);
  }
  const body = parseRequest(TokenBodySchema, rawBody);
  if (body.grant_type === 'authorization_code') {
    // Checked first, so a wrong resource does not consume the code.
    assertResource(body.resource);
    return exchangeAuthorizationCode({
      code: body.code,
      clientId: body.client_id,
      redirectUri: body.redirect_uri,
      codeVerifier: body.code_verifier,
      resource: body.resource,
    }, onEvent);
  }
  if (body.resource !== undefined) assertResource(body.resource);
  return refreshGrant({
    refreshToken: body.refresh_token,
    clientId: body.client_id,
  }, onEvent);
}
