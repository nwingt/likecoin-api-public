import crypto from 'crypto';
import { MCP_RESOURCE_URL } from '../../config/config';
import { likeNFTBookUserCollection } from '../../src/util/firebase';
import { createAuthorizationCode, exchangeAuthorizationCode } from '../../src/util/api/mcp/grant';
import type { McpScope } from '../../src/util/api/mcp/scopes';

export const CLIENT_ID = 'https://client.example/meta.json';
export const CLIENT_NAME = 'Agent';
export const REDIRECT_URI = 'https://client.example/cb';
export const VERIFIER = 'test-code-verifier-0123456789-abcdefghijklmnopq';
export const CODE_CHALLENGE = crypto.createHash('sha256').update(VERIFIER).digest('base64url');

// Also enables MCP for the wallet, since grants cannot be issued otherwise.
export async function authorizeAs(
  wallet: string,
  scopes: McpScope[] = ['books:read'],
): Promise<{ accessToken: string; refreshToken: string; grantId: string }> {
  await likeNFTBookUserCollection.doc(wallet).set({ isMcpEnabled: true }, { merge: true });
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
