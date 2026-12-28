import { Router } from 'express';
import { MCP_OAUTH_ISSUER } from '../../constant';
import { MCP_ENABLED_SCOPES } from '../../util/api/mcp/scopes';
import { MCP_OAUTH_AUTHORIZE_URL, MCP_RESOURCE_URL } from '../../util/api/mcp/config';

const router = Router();

// RFC 9728, the suffixed path is the one derived from a resource URL ending in /mcp.
router.get(['/oauth-protected-resource', '/oauth-protected-resource/mcp'], (req, res) => {
  res.json({
    resource: MCP_RESOURCE_URL,
    authorization_servers: [MCP_OAUTH_ISSUER],
    scopes_supported: MCP_ENABLED_SCOPES,
    bearer_methods_supported: ['header'],
  });
});

// RFC 8414
router.get('/oauth-authorization-server', (req, res) => {
  res.json({
    issuer: MCP_OAUTH_ISSUER,
    authorization_endpoint: MCP_OAUTH_AUTHORIZE_URL,
    token_endpoint: `${MCP_OAUTH_ISSUER}/oauth/token`,
    revocation_endpoint: `${MCP_OAUTH_ISSUER}/oauth/revoke`,
    scopes_supported: MCP_ENABLED_SCOPES,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    // Omitting it would mean client_secret_basic, which public clients cannot do.
    revocation_endpoint_auth_methods_supported: ['none'],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  });
});

export default router;
