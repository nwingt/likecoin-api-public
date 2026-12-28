import crypto from 'crypto';

export default function sha256(value: string, encoding: 'hex' | 'base64url' = 'hex'): string {
  return crypto.createHash('sha256').update(value).digest(encoding);
}
