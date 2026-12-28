import crypto from 'crypto';
import type { Request } from 'express';
import RateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { TEST_MODE } from '../../../constant';

export function createLimiter(limit: number, getKey: (req: Request) => string | undefined) {
  return RateLimit({
    windowMs: 60 * 1000,
    max: TEST_MODE ? Number.MAX_SAFE_INTEGER : limit,
    message: { error: 'TOO_MANY_REQUESTS' },
    skip: (req) => !getKey(req),
    keyGenerator: (req) => getKey(req) as string,
  });
}

export function getWalletKey(req: Request): string | undefined {
  return req.user?.wallet;
}

export function getIpKey(req: Request): string {
  return ipKeyGenerator(req.headers['x-real-ip'] as string || req.ip || '');
}

// Hashed, so the limiter store never holds a usable code or token.
export function getCredentialKey(credential: unknown): string | undefined {
  if (typeof credential !== 'string' || !credential) return undefined;
  return crypto.createHash('sha256').update(credential).digest('hex');
}

// Follows grant_type, so an extra unused field cannot move a request to a fresh bucket.
export function getTokenCredential(body: Record<string, unknown> | undefined): unknown {
  return body?.grant_type === 'refresh_token' ? body.refresh_token : body?.code;
}
