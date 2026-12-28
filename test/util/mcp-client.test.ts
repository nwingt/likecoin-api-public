import {
  describe, it, expect, vi, beforeEach,
} from 'vitest';
import axios from 'axios';
import { assertRedirectUri, resetClientCache, resolveClient } from '../../src/util/api/mcp/client';

const config = vi.hoisted(() => ({ MCP_OAUTH_CLIENT_HOST_ALLOWLIST: '' }));

vi.mock('axios', () => ({ default: { get: vi.fn() } }));
vi.mock('../../config/config', () => config);

const mockGet = vi.mocked(axios.get);
const ID = 'https://client.example/meta.json';
/* eslint-disable camelcase -- client metadata field names */
const doc = { client_id: ID, client_name: 'Agent', redirect_uris: ['https://client.example/cb'] };
/* eslint-enable camelcase */

function respond(data: unknown, contentType = 'application/json') {
  return { data, headers: { 'content-type': contentType } };
}

function clientWith(...redirectUris: string[]) {
  return { clientId: ID, clientName: 'Agent', redirectUris };
}

beforeEach(() => {
  resetClientCache();
  mockGet.mockReset();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  config.MCP_OAUTH_CLIENT_HOST_ALLOWLIST = 'client.example, other.example';
});

describe('resolveClient', () => {
  it('returns the client described by a valid document', async () => {
    mockGet.mockResolvedValue(respond(doc));
    expect(await resolveClient(ID)).toEqual(clientWith('https://client.example/cb'));
  });

  it('accepts unknown grant types, extra fields and private_key_jwt', async () => {
    /* eslint-disable camelcase */
    mockGet.mockResolvedValue(respond({
      ...doc,
      grant_types: ['authorization_code', 'urn:ietf:params:oauth:grant-type:jwt-bearer'],
      token_endpoint_auth_method: 'private_key_jwt',
      token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
      jwks_uri: 'https://client.example/jwks.json',
    }, 'application/json; charset=utf-8'));
    /* eslint-enable camelcase */
    await expect(resolveClient(ID)).resolves.toEqual(clientWith('https://client.example/cb'));
  });

  it('never fetches a URL outside the allowlist or not in canonical https form', async () => {
    await Promise.all([
      'https://evil.example/meta.json',
      'https://sub.client.example/meta.json',
      'https://client.example.evil.example/meta.json',
      'https://client.example./meta.json',
      'http://client.example/meta.json',
      'https://client.example',
      'https://client.example/',
      'https://user:pass@client.example/meta.json',
      'https://client.example@evil.example/meta.json',
      'https://client.example:8443/meta.json',
      'https://client.example:443/meta.json',
      'https://client.example/a/../meta.json',
      'https://client.example/meta.json#frag',
      'https://client.example/meta.json#',
      ' https://client.example/meta.json',
      'https://CLIENT.example/meta.json',
      'https://client.example\\@evil.example/meta.json',
      // Cyrillic es (U+0441) posing as the Latin c.
      'https://\u0441lient.example/meta.json',
      'https://127.0.0.1/meta.json',
      'https://[::1]/meta.json',
      'https://169.254.169.254/latest/meta-data',
      'not a url',
      '',
    ].map((id) => expect(resolveClient(id), id).rejects.toThrow('INVALID_CLIENT')));
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('matches allowlist entries written with capitals', async () => {
    config.MCP_OAUTH_CLIENT_HOST_ALLOWLIST = ' Client.Example ';
    mockGet.mockResolvedValue(respond(doc));
    await expect(resolveClient(ID)).resolves.toEqual(clientWith('https://client.example/cb'));
  });

  it.each([
    // eslint-disable-next-line no-script-url
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'cursor://callback',
    'http://example.com/cb',
    'http://localhost.evil.com/cb',
    'http://localhost@evil.example/cb',
    'https:client.example/cb',
    '/cb',
  ])('ignores the unsupported redirect %s, and rejects a document with nothing else', async (uri) => {
    /* eslint-disable camelcase */
    mockGet.mockResolvedValueOnce(respond({ ...doc, redirect_uris: [uri] }));
    await expect(resolveClient(ID)).rejects.toThrow('INVALID_CLIENT');
    mockGet.mockResolvedValueOnce(respond({ ...doc, redirect_uris: [uri, ...doc.redirect_uris] }));
    /* eslint-enable camelcase */
    const client = await resolveClient(ID);
    expect(client).toEqual(clientWith('https://client.example/cb'));
    expect(() => assertRedirectUri(client, uri)).toThrow('INVALID_REDIRECT_URI');
  });

  it.each([
    ['an HTTP status', () => Promise.reject(Object.assign(new Error('Request failed'), {
      code: 'ERR_BAD_REQUEST', response: { status: 302, data: 'SECRET_BODY' },
    })), 302, 'ERR_BAD_REQUEST'],
    ['the content type', () => Promise.resolve({ ...respond('SECRET_BODY', 'text/html'), status: 200 }), 200, 'content-type'],
    ['the schema', () => Promise.resolve({ ...respond({ ...doc, client_name: '', extra: 'SECRET_BODY' }), status: 200 }), 200, 'schema: client_name'],
    ['the client_id', () => Promise.resolve({ ...respond({ ...doc, client_id: 'SECRET_BODY' }), status: 200 }), 200, 'client_id mismatch'],
  ])('logs %s of a failed lookup without the document', async (_, response, status, reason) => {
    // eslint-disable-next-line no-console
    const warn = vi.mocked(console.warn);
    warn.mockClear();
    mockGet.mockImplementationOnce(response);
    await expect(resolveClient(ID)).rejects.toThrow('INVALID_CLIENT');
    expect(warn.mock.calls).toEqual([[
      'MCP client metadata rejected', { host: 'client.example', status, reason },
    ]]);
  });

  it('accepts a document mixing https and http loopback redirects', async () => {
    const uris = ['https://client.example/cb', 'http://localhost/callback', 'http://127.0.0.1:8080/callback'];
    /* eslint-disable-next-line camelcase */
    mockGet.mockResolvedValue(respond({ ...doc, redirect_uris: uris }));
    await expect(resolveClient(ID)).resolves.toEqual(clientWith(...uris));
  });

  it('rejects every client when the allowlist is empty', async () => {
    config.MCP_OAUTH_CLIENT_HOST_ALLOWLIST = '';
    await expect(resolveClient(ID)).rejects.toThrow('INVALID_CLIENT');
    expect(mockGet).not.toHaveBeenCalled();
  });

  it('fetches without redirects and with time and size limits', async () => {
    mockGet.mockResolvedValue(respond(doc));
    await resolveClient(ID);
    expect(mockGet).toHaveBeenCalledWith(ID, expect.objectContaining({
      maxRedirects: 0,
      timeout: 5000,
      maxContentLength: 65536,
      signal: expect.any(AbortSignal),
    }));
  });

  it('rejects mismatched, incomplete, non-JSON or unfetchable documents', async () => {
    const responses = [
      respond({ ...doc, client_id: 'https://client.example/other.json' }),
      respond({ ...doc, redirect_uris: [] }),
      respond({ ...doc, redirect_uris: 'https://client.example/cb' }),
      respond({ ...doc, redirect_uris: [1] }),
      respond({ ...doc, client_name: undefined }),
      respond({ ...doc, client_name: '' }),
      respond(null),
      respond('<html>', 'text/html'),
      respond(doc, 'text/plain'),
    ];
    for (const response of responses) {
      mockGet.mockResolvedValueOnce(response);
      // eslint-disable-next-line no-await-in-loop
      await expect(resolveClient(ID)).rejects.toThrow('INVALID_CLIENT');
    }
    mockGet.mockRejectedValueOnce(new Error('ECONNRESET'));
    await expect(resolveClient(ID)).rejects.toThrow('INVALID_CLIENT');
    expect(mockGet).toHaveBeenCalledTimes(responses.length + 1);
  });

  it('caches successful results only', async () => {
    mockGet.mockRejectedValueOnce(new Error('ECONNRESET'));
    mockGet.mockResolvedValue(respond(doc));
    await expect(resolveClient(ID)).rejects.toThrow('INVALID_CLIENT');
    await resolveClient(ID);
    await resolveClient(ID);
    expect(mockGet).toHaveBeenCalledTimes(2);
  });
});

describe('assertRedirectUri', () => {
  function expectRejected(client: ReturnType<typeof clientWith>, uris: string[]) {
    uris.forEach((uri) => {
      expect(() => assertRedirectUri(client, uri), uri).toThrow('INVALID_REDIRECT_URI');
    });
  }

  it('requires an exact match', () => {
    const client = clientWith('https://client.example/cb');
    expect(() => assertRedirectUri(client, 'https://client.example/cb')).not.toThrow();
    expectRejected(client, [
      'https://client.example/cb/',
      'https://client.example/cb?x=1',
      'https://client.example:8443/cb',
      'https://evil.example/cb',
    ]);
  });

  it('ignores the port of http loopback redirects', () => {
    const client = clientWith('http://localhost/callback', 'http://127.0.0.1/callback');
    [
      'http://localhost/callback',
      'http://localhost:53682/callback',
      'http://127.0.0.1:53682/callback',
    ].forEach((uri) => {
      expect(() => assertRedirectUri(client, uri), uri).not.toThrow();
    });
    expectRejected(client, [
      'http://localhost:53682/other',
      'http://localhost:53682/callback?x=1',
      'https://localhost:53682/callback',
      'http://localhost.evil.com/callback',
      'http://localhost:53682@evil.example/callback',
      'http://localhost:999999/callback',
      'http://[::1]:53682/callback',
    ]);
  });

  it('does not treat localhost and 127.0.0.1 as the same host', () => {
    expectRejected(clientWith('http://localhost/callback'), ['http://127.0.0.1:53682/callback']);
  });

  it('keeps the port significant for other hosts', () => {
    expectRejected(clientWith('http://client.example/cb'), ['http://client.example:8080/cb']);
    expectRejected(clientWith('http://localhost.evil.com/cb'), ['http://localhost.evil.com:8080/cb']);
  });
});
