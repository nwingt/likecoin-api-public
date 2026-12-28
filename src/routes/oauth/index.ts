import express, {
  Router, type Request, type Response, type NextFunction,
} from 'express';
import { jwtAuth } from '../../middleware/jwt';
import {
  approveAuthorization,
  denyAuthorization,
  exchangeToken,
  oauthErrorHandler,
  previewAuthorization,
} from '../../util/api/mcp/authorize';
import { revokeToken, listGrants, revokeGrant } from '../../util/api/mcp/grant';
import {
  createLimiter, getCredentialKey, getIpKey, getTokenCredential, getWalletKey,
} from '../../util/api/mcp/rateLimit';
import {
  ApproveBodySchema,
  DenyBodySchema,
  PreviewBodySchema,
  RevokeBodySchema,
  parseRequest,
} from '../../util/api/mcp/schemas';
import { ValidationError } from '../../util/ValidationError';

const router = Router();

// Wallets are free to create, so the IP cap bounds the outbound client lookups of one caller.
const authorizeLimiters = [createLimiter(30, getWalletKey), createLimiter(90, getIpKey)];

// Hosted clients share server IPs, so the tight limit is per credential and the IP one is loose.
const tokenIpLimiter = createLimiter(600, getIpKey);
const tokenCredentialLimiter = createLimiter(
  10,
  (req) => getCredentialKey(getTokenCredential(req.body)),
);
const revokeIpLimiter = createLimiter(600, getIpKey);
const revokeCredentialLimiter = createLimiter(10, (req) => getCredentialKey(req.body?.token));

const parseForm = express.urlencoded({ extended: false });

function noStore(req: Request, res: Response, next: NextFunction): void {
  res.set('Cache-Control', 'no-store');
  next();
}

// A third-party app's token must not mint or manage grants that outlive it.
function requireFirstParty(req: Request, res: Response, next: NextFunction): void {
  if (req.user?.azp) {
    next(new ValidationError('OAUTH_FIRST_PARTY_ONLY', 403));
    return;
  }
  next();
}

const firstPartyAuth = (permission: string) => [jwtAuth(permission), requireFirstParty];

function getWallet(req: Request): string {
  const wallet = req.user?.wallet;
  if (!wallet) throw new ValidationError('WALLET_NOT_SET', 403);
  return wallet;
}

router.post(
  '/authorize/preview',
  firstPartyAuth('read:nftbook'),
  authorizeLimiters,
  async (req, res, next) => {
    try {
      const wallet = getWallet(req);
      const body = parseRequest(PreviewBodySchema, req.body);
      res.json(await previewAuthorization(wallet, body));
    } catch (err) {
      next(err);
    }
  },
);

router.post(
  '/authorize/approve',
  firstPartyAuth('write:nftbook'),
  authorizeLimiters,
  async (req, res, next) => {
    try {
      const wallet = getWallet(req);
      const body = parseRequest(ApproveBodySchema, req.body);
      res.json(await approveAuthorization(wallet, body));
    } catch (err) {
      next(err);
    }
  },
);

router.post(
  '/authorize/deny',
  firstPartyAuth('read:nftbook'),
  authorizeLimiters,
  async (req, res, next) => {
    try {
      const wallet = getWallet(req);
      const body = parseRequest(DenyBodySchema, req.body);
      res.json(await denyAuthorization(wallet, body));
    } catch (err) {
      next(err);
    }
  },
);

router.post(
  '/token',
  noStore,
  tokenIpLimiter,
  parseForm,
  tokenCredentialLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      res.json(await exchangeToken(req.body));
    } catch (err) {
      next(err);
    }
  },
  oauthErrorHandler,
);

router.post(
  '/revoke',
  revokeIpLimiter,
  parseForm,
  revokeCredentialLimiter,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { token } = parseRequest(RevokeBodySchema, req.body);
      await revokeToken(token);
      res.sendStatus(200);
    } catch (err) {
      next(err);
    }
  },
  oauthErrorHandler,
);

router.get('/grants', firstPartyAuth('read:nftbook'), async (req, res, next) => {
  try {
    res.json({ grants: await listGrants(getWallet(req)) });
  } catch (err) {
    next(err);
  }
});

router.delete('/grants/:id', firstPartyAuth('write:nftbook'), async (req, res, next) => {
  try {
    await revokeGrant(getWallet(req), req.params.id as string);
    res.sendStatus(204);
  } catch (err) {
    next(err);
  }
});

export default router;
