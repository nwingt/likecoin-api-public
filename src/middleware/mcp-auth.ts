import type { Request, Response, NextFunction } from 'express';
import { getBearerChallenge } from '../util/api/mcp/challenge';
import { verifyAccessToken } from '../util/api/mcp/grant';
import { MCP_ENABLED_SCOPES } from '../util/api/mcp/scopes';
import { MCP_ALLOWED_ORIGINS } from '../../config/config';

const allowedOrigins = (MCP_ALLOWED_ORIGINS || '').split(',').map((o) => o.trim()).filter(Boolean);

// Required by Streamable HTTP, so a web page cannot drive the server via DNS rebinding.
export function mcpOriginGuard(req: Request, res: Response, next: NextFunction): void {
  const origin = req.get('Origin');
  if (origin !== undefined && !allowedOrigins.includes(origin)) {
    res.status(403).json({ error: 'ORIGIN_NOT_ALLOWED' });
    return;
  }
  // Without this a browser client cannot read the authentication challenge.
  if (origin !== undefined) res.set('Access-Control-Expose-Headers', 'WWW-Authenticate');
  next();
}

// Deliberately separate from jwtAuth, a login JWT must never grant MCP access.
export async function mcpAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const token = /^Bearer +(.+)$/i.exec(req.get('Authorization') || '')?.[1];
    const ctx = token ? await verifyAccessToken(token) : null;
    if (!ctx) {
      res.set('WWW-Authenticate', getBearerChallenge({
        scope: MCP_ENABLED_SCOPES.join(' '),
        error: token ? 'invalid_token' : undefined,
      }));
      res.status(401).json({ error: token ? 'invalid_token' : 'unauthorized' });
      return;
    }
    req.mcp = ctx;
    next();
  } catch (err) {
    next(err);
  }
}
