import { getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/server';
import { MCP_RESOURCE_URL } from '../../../../config/config';

// RFC 6750 challenge, pointing clients at the RFC 9728 metadata to start authorization.
// eslint-disable-next-line import/prefer-default-export
export function getBearerChallenge({ scope, error }: { scope: string; error?: string }): string {
  const metadataUrl = getOAuthProtectedResourceMetadataUrl(new URL(MCP_RESOURCE_URL));
  const params = [`resource_metadata="${metadataUrl}"`, `scope="${scope}"`];
  if (error) params.push(`error="${error}"`);
  return `Bearer ${params.join(', ')}`;
}
