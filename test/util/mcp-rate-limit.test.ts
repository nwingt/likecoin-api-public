/* eslint-disable camelcase -- OAuth request field names */
import { describe, it, expect } from 'vitest';
import {
  getCredentialKey, getIpKey, getTokenCredential, getWalletKey,
} from '../../src/util/api/mcp/rateLimit';

const SECRET = '00000000-0000-0000-0000-000000000000.raw-secret-value';

describe('MCP OAuth rate limit keys', () => {
  it('wallet key 取自登入 wallet', () => {
    expect(getWalletKey({ user: { wallet: '0xA' } } as any)).toBe('0xA');
    expect(getWalletKey({} as any)).toBeUndefined();
  });

  it('IP key 優先用 x-real-ip', () => {
    const key = (headers: object, ip?: string) => getIpKey({ headers, ip } as any);
    expect(key({ 'x-real-ip': '203.0.113.1' }, '10.0.0.1')).toBe('203.0.113.1');
    expect(key({}, '10.0.0.1')).toBe('10.0.0.1');
    expect(key({ 'x-real-ip': '203.0.113.2' })).not.toBe(key({ 'x-real-ip': '203.0.113.1' }));
  });

  it('同一 credential 同一 key，不同則不同，且不含原文', () => {
    const key = getCredentialKey(SECRET) as string;
    expect(getCredentialKey(SECRET)).toBe(key);
    expect(getCredentialKey(`${SECRET}x`)).not.toBe(key);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(key).not.toContain('raw-secret-value');
  });

  it('沒有字串 credential 時沒有 key', () => {
    for (const value of [undefined, '', ['a', 'b'], 1]) {
      expect(getCredentialKey(value)).toBeUndefined();
    }
  });

  it('token 端點只取 grant_type 實際使用的 credential', () => {
    const body = { code: 'the-code', refresh_token: 'the-refresh-token' };
    expect(getTokenCredential({ ...body, grant_type: 'authorization_code' })).toBe('the-code');
    expect(getTokenCredential({ ...body, grant_type: 'refresh_token' })).toBe('the-refresh-token');
    expect(getTokenCredential(undefined)).toBeUndefined();
  });
});
