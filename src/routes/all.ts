import { Router } from 'express';
import arweave from './arweave';
import email from './email';
import files from './files';
import likerland from './likerland';
import likernft from './likernft';
import mcp from './mcp';
import misc from './misc';
import oauth from './oauth';
import plus from './plus';
import slack from './slack';
import users from './users';
import wallet from './wallet';
import wellKnown from './well-known';

const router = Router();

router.use('/.well-known', wellKnown);
router.use('/arweave', arweave);
router.use('/email', email);
router.use('/files', files);
router.use('/likerland', likerland);
router.use('/likernft', likernft);
router.use('/mcp', mcp);
router.use('/misc', misc);
router.use('/oauth', oauth);
router.use('/plus', plus);
router.use('/slack', slack);
router.use('/users', users);
router.use('/wallet', wallet);

export default router;
