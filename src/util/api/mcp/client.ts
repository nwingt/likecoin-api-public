import axios from 'axios';
import LRU from 'lru-cache';
import { z } from 'zod';
import { ValidationError } from '../../ValidationError';
import { MCP_OAUTH_CLIENT_HOST_ALLOWLIST } from '../../../../config/config';

const FETCH_TIMEOUT_MS = 5000;
const MAX_DOCUMENT_BYTES = 64 * 1024;
const JSON_CONTENT_TYPE_REGEX = /^application\/([\w.-]+\+)?json\s*(;|$)/i;
const LOOPBACK_ORIGIN_REGEX = /^(http:\/\/(?:localhost|127\.0\.0\.1))(?::\d+)?(?=[/?]|$)/;

// Consent redirects the browser to these, so schemes such as javascript: must never get through.
function isSafeRedirectUri(uri: string): boolean {
  return (
    URL.canParse(uri)
    && (uri.startsWith('https://') || LOOPBACK_ORIGIN_REGEX.test(uri))
  );
}

const ClientDocumentSchema = z.object({
  client_id: z.string(),
  client_name: z.string().min(1),
  // Unsupported entries, such as custom schemes, are dropped rather than failing the document.
  redirect_uris: z.array(z.string())
    .transform((uris) => uris.filter(isSafeRedirectUri))
    .refine((uris) => uris.length > 0),
});

export interface McpClientInfo {
  clientId: string;
  clientName: string;
  redirectUris: string[];
}

const clientCache = new LRU<string, McpClientInfo>({ max: 100, ttl: 10 * 60 * 1000 });

export function resetClientCache(): void {
  clientCache.clear();
}

function invalidClient(): ValidationError {
  return new ValidationError('INVALID_CLIENT', 400);
}

// This is the SSRF guard of the fetch below, so it runs before any network access.
function isAllowedClientId(clientId: string): boolean {
  if (!URL.canParse(clientId)) return false;
  const url = new URL(clientId);
  const allowedHosts = (MCP_OAUTH_CLIENT_HOST_ALLOWLIST || '').split(',').map((host) => host.trim().toLowerCase());
  // Comparing with href rejects anything URL parsing would rewrite, such as dot segments.
  return (
    url.href === clientId
    && url.protocol === 'https:'
    && allowedHosts.includes(url.hostname)
    && url.pathname !== '/'
    && !url.port
    && !url.username
    && !url.password
    && !clientId.includes('#')
  );
}

function documentError(reason: string, status: number): Error {
  return Object.assign(new Error(reason), { status });
}

// Says which check failed, and never includes the document itself.
function logRejectedClient(clientId: string, err: unknown): void {
  const {
    code, message, status, response,
  } = err as {
    code?: string; message: string; status?: number; response?: { status?: number };
  };
  // eslint-disable-next-line no-console
  console.warn('MCP client metadata rejected', {
    host: new URL(clientId).host,
    status: status ?? response?.status,
    reason: code || message,
  });
}

async function fetchClientDocument(clientId: string): Promise<McpClientInfo> {
  const { data, headers, status } = await axios.get(clientId, {
    // A redirect could lead anywhere, so it is never followed.
    maxRedirects: 0,
    timeout: FETCH_TIMEOUT_MS,
    // The axios timeout only covers idle sockets, this caps a slowly dripped response.
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    maxContentLength: MAX_DOCUMENT_BYTES,
  });
  if (!JSON_CONTENT_TYPE_REGEX.test(String(headers['content-type']))) {
    throw documentError('content-type', status);
  }
  // Unknown fields and grant types are stripped rather than rejected.
  const { success, data: document, error } = ClientDocumentSchema.safeParse(data);
  if (!success) {
    const paths = error.issues.map((issue) => issue.path.join('.') || '(root)');
    throw documentError(`schema: ${paths.join(', ')}`, status);
  }
  if (document.client_id !== clientId) throw documentError('client_id mismatch', status);
  return { clientId, clientName: document.client_name, redirectUris: document.redirect_uris };
}

export async function resolveClient(clientId: string): Promise<McpClientInfo> {
  if (!isAllowedClientId(clientId)) throw invalidClient();
  const cached = clientCache.get(clientId);
  if (cached) return cached;

  const client = await fetchClientDocument(clientId).catch((err) => {
    logRejectedClient(clientId, err);
    throw invalidClient();
  });
  clientCache.set(clientId, client);
  return client;
}

// RFC 8252: native apps listen on an ephemeral port, so it is ignored for http loopback.
function stripLoopbackPort(uri: string): string {
  return uri.replace(LOOPBACK_ORIGIN_REGEX, '$1');
}

export function assertRedirectUri(client: McpClientInfo, redirectUri: string): void {
  const isRegistered = client.redirectUris.some((registered) => (
    registered === redirectUri
    || (
      LOOPBACK_ORIGIN_REGEX.test(registered)
      && URL.canParse(redirectUri)
      && stripLoopbackPort(registered) === stripLoopbackPort(redirectUri)
    )
  ));
  if (!isRegistered) throw new ValidationError('INVALID_REDIRECT_URI', 400);
}
