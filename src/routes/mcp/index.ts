import { Router } from 'express';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { mcpAuth, mcpOriginGuard } from '../../middleware/mcp-auth';
import { createLimiter, getIpKey } from '../../util/api/mcp/rateLimit';
import { handleMcpRequest } from '../../util/api/mcp/server';

const router = Router();

// Hosted clients share server IPs, so the tight limit is per grant and the IP one is loose.
const ipLimiter = createLimiter(600, getIpKey);
const grantLimiter = createLimiter(60, (req) => req.mcp?.grantId);

router.post('/', mcpOriginGuard, ipLimiter, mcpAuth, grantLimiter, async (req, res) => {
  // Left undefined, the SDK would parse the body itself and slip past the batch check.
  const body = req.body ?? {};
  const handle = toNodeHandler(
    { fetch: (webRequest) => handleMcpRequest(req, req.mcp!, body, webRequest) },
    // eslint-disable-next-line no-console
    { onerror: (err) => console.error(err) },
  );
  await handle(req, res, body);
});

// Stateless, so there is no SSE stream to GET nor session to DELETE.
router.all('/', (req, res) => {
  res.set('Allow', 'POST').sendStatus(405);
});

export default router;
