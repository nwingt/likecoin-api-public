/* eslint-disable camelcase -- OAuth request field names */
import { describe, it, expect } from 'vitest';
import {
  getCredentialKey, getIpKey, getTokenCredential, getWalletKey,
} from '../../src/util/api/mcp/rateLimit';

const SECRET = '00000000-0000-0000-0000-000000000000.raw-secret-value';

describe('MCP OAuth rate limit keys', () => {
  it('takes the wallet key from the login wallet', () => {
    expect(getWalletKey({ user: { wallet: '0xA' } } as any)).toBe('0xA');
    expect(getWalletKey({} as any)).toBeUndefined();
  });

  it('prefers x-real-ip for the IP key', () => {
    const key = (headers: object, ip?: string) => getIpKey({ headers, ip } as any);
    expect(key({ 'x-real-ip': '203.0.113.1' }, '10.0.0.1')).toBe('203.0.113.1');
    expect(key({}, '10.0.0.1')).toBe('10.0.0.1');
    expect(key({ 'x-real-ip': '203.0.113.2' })).not.toBe(key({ 'x-real-ip': '203.0.113.1' }));
  });

  it('gives one key per credential, without the credential itself', () => {
    const key = getCredentialKey(SECRET) as string;
    expect(getCredentialKey(SECRET)).toBe(key);
    expect(getCredentialKey(`${SECRET}x`)).not.toBe(key);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(key).not.toContain('raw-secret-value');
  });

  it('gives no key without a string credential', () => {
    for (const value of [undefined, '', ['a', 'b'], 1]) {
      expect(getCredentialKey(value)).toBeUndefined();
    }
  });

  it('keys the token endpoint on the credential its grant_type uses', () => {
    const body = { code: 'the-code', refresh_token: 'the-refresh-token' };
    expect(getTokenCredential({ ...body, grant_type: 'authorization_code' })).toBe('the-code');
    expect(getTokenCredential({ ...body, grant_type: 'refresh_token' })).toBe('the-refresh-token');
    expect(getTokenCredential(undefined)).toBeUndefined();
  });
});
