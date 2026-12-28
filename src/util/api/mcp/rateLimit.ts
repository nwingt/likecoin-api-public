import crypto from 'crypto';
import type { Request } from 'express';
import { ipKeyGenerator } from 'express-rate-limit';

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
