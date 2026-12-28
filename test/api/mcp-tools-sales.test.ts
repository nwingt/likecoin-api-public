import {
  describe, it, expect, beforeEach, afterEach, vi,
} from 'vitest';
import crypto from 'crypto';

import mockEVMAddress from './address';
import axiosist from './axiosist';
import { jwtSign } from './jwt';
import { authorizeAs, makeNFTBookStub, rpc } from './mcp-helpers';
import { makeTimestampFromMillis as ts } from '../stub/firebase';
import { likeNFTBookCollection, likeNFTBookUserCollection } from '../../src/util/firebase';
import publisher from '../../src/util/gcloudPub';
import * as plusReport from '../../src/util/api/plus/report';
import { LIKER_NFT_BOOK_GLOBAL_READONLY_MODERATOR_ADDRESSES } from '../../config/config';

const WALLET_A = mockEVMAddress('a1');
const WALLET_B = mockEVMAddress('b2');
const BOOK_A = mockEVMAddress(0x80);
const BOOK_B = mockEVMAddress(0x81);
const BOOK_B_MOD = mockEVMAddress(0x82);
const UNKNOWN_ID = mockEVMAddress(0x1);
const PAID_ID = '11111111-1111-4111-8111-111111111111';
const UNPAID_ID = '22222222-2222-4222-8222-222222222222';
const BOOK_B_ORDER_ID = '33333333-3333-4333-8333-333333333333';
const PERIOD = '2026-11';
const RAW_IDS = [PAID_ID, UNPAID_ID, BOOK_B_ORDER_ID, 'pi_secret'];
const refOf = (id: string) => crypto.createHash('sha256').update(id).digest('hex').slice(0, 16);

const ORDER_KEYS = [
  'orderRef', 'timestamp', 'classId', 'priceIndex', 'priceName', 'quantity', 'priceUsd',
  'originalPriceUsd', 'totalPriceUsd', 'currency', 'status', 'isGift', 'hasCoupon',
];
const COMMISSION_KEYS = [
  'orderRef', 'isOwnBook', 'type', 'classId', 'priceIndex', 'collectionId', 'amountCents',
  'amountTotalCents', 'stripeFeeCents', 'currency', 'timestamp',
];
const PAYOUT_KEYS = [
  'periodId', 'classId', 'amountCents', 'currency', 'status', 'readingTimeMs', 'ttsTimeMs',
  'readRateUsdPerMin', 'ttsRateUsdPerMin', 'updatedAt',
];
const SUMMARY_KEYS = ['totalCents', 'paidCents', 'pendingCents', 'periodCount', 'bookCount'];
const AUDIT_KEYS = [
  'logType', 'wallet', 'grantId', 'clientId', 'tool', 'isError', 'outcome', 'durationMs', 'argKeys',
  'unknownArgCount',
];

// Every one of these is stored on an order or commission, and none may reach the agent.
const SECRETS = [
  'buyer@example.com', 'secret-buyer-wallet', 'secret-claim-token', 'cs_secret_session',
  'SECRETCOUPON', 'secret buyer message', 'gift-to@example.com', 'Secret Recipient',
  'Secret Sender', 'secret gift note', '+852 5555 0000', 'Secret Street', 'secret-tracking',
  'secret-tx-hash', 'secret-channel', 'secret auto memo', 'secret-error', 'SECRET_IP',
  'tr_secret', 'ch_secret', 'acct_secret', 'pi_secret', 'secret description',
];

let tokenA: string;
let grantIdA: string;
let publish: ReturnType<typeof vi.spyOn>;

async function setOrder(classId: string, id: string, data: Record<string, unknown> = {}) {
  await likeNFTBookCollection.doc(classId).collection('transactions').doc(id).set({
    type: 'stripe',
    classId,
    email: 'buyer@example.com',
    wallet: 'secret-buyer-wallet',
    claimToken: 'secret-claim-token',
    sessionId: 'cs_secret_session',
    status: 'completed',
    isPaid: true,
    price: 8,
    priceInDecimal: 800,
    originalPriceInDecimal: 1000,
    priceIndex: 0,
    priceName: 'Ebook',
    quantity: 2,
    coupon: 'SECRETCOUPON',
    message: 'secret buyer message',
    isGift: true,
    giftInfo: {
      toEmail: 'gift-to@example.com',
      toName: 'Secret Recipient',
      fromName: 'Secret Sender',
      message: 'secret gift note',
    },
    phone: '+852 5555 0000',
    shippingDetails: { name: 'Secret Recipient', address: { line1: 'Secret Street' } },
    trackingNumber: 'secret-tracking',
    txHash: 'secret-tx-hash',
    from: 'secret-channel',
    autoMemo: 'secret auto memo',
    errorMessage: 'secret-error',
    ipCountry: 'SECRET_IP',
    timestamp: ts(1_700_000_000_000),
    ...data,
  } as any);
}

async function setCommission(wallet: string, id: string, data: Record<string, unknown> = {}) {
  await likeNFTBookUserCollection.doc(wallet).collection('commissions').doc(id).set({
    type: 'connectedWallet',
    ownerWallet: wallet,
    classId: BOOK_A,
    priceIndex: 0,
    collectionId: 'collection-1',
    transferId: 'tr_secret',
    chargeId: 'ch_secret',
    stripeConnectAccountId: 'acct_secret',
    paymentId: 'pi_secret',
    amountTotal: 800,
    amount: 500,
    currency: 'usd',
    stripeFeeAmount: 40,
    description: 'secret description',
    buyerEmail: 'buyer@example.com',
    timestamp: ts(1_700_000_000_000),
    ...data,
  } as any);
}

async function setPayout(wallet: string, classId: string, periodId: string = PERIOD) {
  await likeNFTBookUserCollection.doc(wallet).collection('plusReadingPayouts')
    .doc(`${periodId}_${classId}`).set({
      periodId,
      classId,
      amountCents: 123,
      currency: 'usd',
      status: 'paid',
      readingTimeMs: 1000,
      ttsTimeMs: 500,
      transferId: 'tr_secret',
      updatedAt: ts(1_700_000_000_000),
    } as any);
}

function callTool(name: string, args: Record<string, unknown>, token = tokenA) {
  return rpc('tools/call', { name, arguments: args }, token);
}

async function callRaw(name: string, args: Record<string, unknown>, token = tokenA) {
  const res = await callTool(name, args, token);
  expect(res.status).toBe(200);
  return res.data.result;
}

async function call(name: string, args: Record<string, unknown>, token = tokenA) {
  const result = await callRaw(name, args, token);
  expect(result.isError).toBeUndefined();
  return JSON.parse(result.content[0].text);
}

async function toolError(name: string, args: Record<string, unknown>, token = tokenA) {
  const result = await callRaw(name, args, token);
  expect(result.isError).toBe(true);
  return result.content[0].text;
}

function auditRecords() {
  return publish.mock.calls.map((c: any[]) => c[2]).filter((r) => r.logType === 'MCPToolCall');
}

function expectNoSecrets(value: unknown) {
  const text = JSON.stringify(value);
  SECRETS.forEach((secret) => expect(text).not.toContain(secret));
}

beforeEach(async () => {
  publish = vi.spyOn(publisher, 'publish').mockResolvedValue(undefined);
  await makeNFTBookStub(BOOK_A, { ownerWallet: WALLET_A });
  await makeNFTBookStub(BOOK_B, { ownerWallet: WALLET_B });
  await makeNFTBookStub(BOOK_B_MOD, { ownerWallet: WALLET_B, moderatorWallets: [WALLET_A] });
  await setOrder(BOOK_A, PAID_ID);
  await setOrder(BOOK_A, UNPAID_ID, { isPaid: false, status: 'new' });
  await setOrder(BOOK_B, BOOK_B_ORDER_ID);
  // The stub drops subcollection writes under a missing document.
  await likeNFTBookUserCollection.doc(WALLET_A).set({});
  await likeNFTBookUserCollection.doc(WALLET_B).set({});
  await setCommission(WALLET_A, 'commission-a');
  await setCommission(WALLET_B, 'commission-b', { classId: BOOK_B, amount: 999 });
  await setPayout(WALLET_A, BOOK_A);
  await setPayout(WALLET_B, BOOK_B);
  ({ accessToken: tokenA, grantId: grantIdA } = await authorizeAs(WALLET_A, ['sales:read']));
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('list_orders', () => {
  it('returns the paid orders of an owned book with exactly the allowed fields', async () => {
    const result = await call('list_orders', { classId: BOOK_A });
    expect(Object.keys(result).sort()).toEqual(['nextCursor', 'orders']);
    expect(result.nextCursor).toBeNull();
    expect(result.orders).toHaveLength(1);
    expect(Object.keys(result.orders[0]).sort()).toEqual([...ORDER_KEYS].sort());
    expect(result.orders[0]).toEqual({
      orderRef: refOf(PAID_ID),
      timestamp: 1_700_000_000_000,
      classId: BOOK_A,
      priceIndex: 0,
      priceName: 'Ebook',
      quantity: 2,
      priceUsd: 8,
      originalPriceUsd: 10,
      totalPriceUsd: 16,
      currency: 'usd',
      status: 'completed',
      isGift: true,
      hasCoupon: true,
    });
    expectNoSecrets(result);
  });

  it('pages newest first, without ever showing a raw order id', async () => {
    const newer = '44444444-4444-4444-8444-444444444444';
    await setOrder(BOOK_A, newer, { timestamp: ts(1_800_000_000_000) });
    const first = await call('list_orders', { classId: BOOK_A, limit: 1 });
    expect(first.orders.map((o: any) => o.orderRef)).toEqual([refOf(newer)]);
    expect(first.nextCursor).toBe(refOf(newer));
    const second = await call('list_orders', { classId: BOOK_A, limit: 1, cursor: first.nextCursor });
    expect(second.orders.map((o: any) => o.orderRef)).toEqual([refOf(PAID_ID)]);
    expect(second.nextCursor).toBeNull();
    const text = JSON.stringify([first, second]);
    [...RAW_IDS, newer].forEach((id) => expect(text).not.toContain(id));
  });

  it.each([
    'forged',
    refOf(BOOK_B_ORDER_ID),
    refOf(UNPAID_ID),
    PAID_ID,
  ])('rejects the cursor %s, which is not one of the book', async (cursor) => {
    expect(await toolError('list_orders', { classId: BOOK_A, cursor })).toBe('INVALID_CURSOR');
  });

  it('takes the price of an early order from its dollar amount', async () => {
    const early = '55555555-5555-4555-8555-555555555555';
    await likeNFTBookCollection.doc(BOOK_A).collection('transactions').doc(early).set({
      isPaid: true, price: 7.99, quantity: 3, timestamp: ts(1_600_000_000_000),
    } as any);
    const { orders } = await call('list_orders', { classId: BOOK_A });
    expect(orders.find((o: any) => o.orderRef === refOf(early)))
      .toMatchObject({ priceUsd: 7.99, totalPriceUsd: 23.97 });
  });

  it.each([
    {},
    { classId: `${BOOK_A}/transactions/x` },
    { classId: BOOK_A, limit: 0 },
    { classId: BOOK_A, limit: 101 },
    { classId: BOOK_A, cursor: 1 },
  ])('rejects invalid input %j', async (args) => {
    expect(await toolError('list_orders', args)).toContain('INVALID_ARGUMENTS');
  });

  it('answers for books of others as for a nonexistent one, even as a collaborator', async () => {
    const notFound = await toolError('list_orders', { classId: UNKNOWN_ID });
    expect(notFound).toBe('CLASS_ID_NOT_FOUND');
    expect(await toolError('list_orders', { classId: BOOK_B })).toBe(notFound);
    expect(await toolError('list_orders', { classId: BOOK_B_MOD })).toBe(notFound);
  });

  it('gives a global read-only moderator no privilege', async () => {
    const moderator = mockEVMAddress('d4');
    // The list is empty by default, and shared by reference with the source.
    LIKER_NFT_BOOK_GLOBAL_READONLY_MODERATOR_ADDRESSES.push(moderator);
    try {
      const { accessToken } = await authorizeAs(moderator, ['sales:read']);
      expect(await toolError('list_orders', { classId: BOOK_B }, accessToken))
        .toBe('CLASS_ID_NOT_FOUND');
    } finally {
      LIKER_NFT_BOOK_GLOBAL_READONLY_MODERATOR_ADDRESSES.pop();
    }
  });
});

describe('get_sales_report', () => {
  it('returns the allowlisted projection of the commissions endpoint', async () => {
    const viaHttp = await axiosist.get('/api/likernft/book/user/commissions/list', {
      headers: { Authorization: `Bearer ${jwtSign({ wallet: WALLET_A, permissions: ['read:nftbook'] })}` },
    });
    expect(viaHttp.data.commissions).toHaveLength(1);
    const result = await call('get_sales_report', { report: 'commissions' });
    const [row] = viaHttp.data.commissions;
    expect(result).toEqual({
      commissions: [{
        orderRef: refOf(row.paymentId),
        isOwnBook: true,
        type: row.type,
        classId: row.classId,
        priceIndex: row.priceIndex,
        collectionId: row.collectionId,
        amountCents: row.amount,
        amountTotalCents: row.amountTotal,
        stripeFeeCents: row.stripeFeeAmount,
        currency: row.currency,
        timestamp: row.timestamp,
      }],
      hasMore: false,
    });
    expect(Object.keys(result.commissions[0]).sort()).toEqual([...COMMISSION_KEYS].sort());
    expectNoSecrets(result);
  });

  it('marks earnings from a book of another publisher, without naming the owner', async () => {
    await setCommission(WALLET_A, 'commission-a-on-b', {
      type: 'channelCommission', classId: BOOK_B, ownerWallet: WALLET_B, paymentId: BOOK_B_ORDER_ID,
    });
    const result = await call('get_sales_report', { report: 'commissions' });
    expect(result.commissions[1]).toEqual({
      orderRef: refOf(BOOK_B_ORDER_ID),
      isOwnBook: false,
      type: 'channelCommission',
      classId: BOOK_B,
      priceIndex: 0,
      collectionId: 'collection-1',
      amountCents: 500,
      amountTotalCents: 800,
      stripeFeeCents: 40,
      currency: 'usd',
      timestamp: 1_700_000_000_000,
    });
    const text = JSON.stringify(result);
    expect(text).not.toContain(WALLET_B);
    RAW_IDS.forEach((id) => expect(text).not.toContain(id));
  });

  it.each([
    ['no owner wallet', null],
    ['a pre-migration owner wallet', 'like1oldwallet'],
  ])('leaves isOwnBook out for a row with %s', async (_, ownerWallet) => {
    await setCommission(WALLET_A, 'commission-legacy', { ownerWallet });
    const { commissions } = await call('get_sales_report', { report: 'commissions' });
    expect(commissions[1]).not.toHaveProperty('isOwnBook');
  });

  it('says there may be more commissions when the cap is reached', async () => {
    await Promise.all(Array.from({ length: 249 }, (_, i) => setCommission(WALLET_A, `c-${i}`)));
    expect((await call('get_sales_report', { report: 'commissions' })).hasMore).toBe(true);
  });

  it('returns the Plus reading report of the publisher only', async () => {
    const result = await call('get_sales_report', { report: 'plus_reading' });
    expect(Object.keys(result).sort()).toEqual(['hasMore', 'payouts', 'summary']);
    expect(result.hasMore).toBe(false);
    expect(Object.keys(result.payouts[0]).sort()).toEqual([...PAYOUT_KEYS].sort());
    expect(Object.keys(result.summary).sort()).toEqual([...SUMMARY_KEYS].sort());
    expect(result.payouts.map((p: any) => p.classId)).toEqual([BOOK_A]);
    expect(result.summary.totalCents).toBe(123);
    expectNoSecrets(result);
  });

  it('passes the period on to the report', async () => {
    const report = vi.spyOn(plusReport, 'getPlusReadingReportForWallet');
    await call('get_sales_report', { report: 'plus_reading', period: PERIOD });
    expect(report).toHaveBeenCalledWith(WALLET_A, { periodId: PERIOD });
  });

  it('lists at most 250 payouts, while summing all of them', async () => {
    const classIds = Array.from({ length: 251 }, (_, i) => mockEVMAddress(0x1000 + i));
    await Promise.all(classIds.map((classId) => setPayout(WALLET_A, classId)));
    const { payouts, summary, hasMore } = await call('get_sales_report', { report: 'plus_reading' });
    expect(hasMore).toBe(true);
    expect(payouts).toHaveLength(250);
    expect(summary.bookCount).toBe(252);
  });

  it.each([
    {},
    { report: 'other' },
    { report: 'commissions', wallet: WALLET_B },
    { report: 'plus_reading', wallet: WALLET_B },
    { report: 'plus_reading', period: '2026-13' },
    { report: 'commissions', period: PERIOD },
  ])('rejects invalid input %j', async (args) => {
    expect(await toolError('get_sales_report', args)).toContain('INVALID_ARGUMENTS');
  });
});

describe('sales tool scopes', () => {
  it('neither lists nor runs the sales tools with books:read only', async () => {
    const { accessToken } = await authorizeAs(WALLET_A, ['books:read']);
    const list = await rpc('tools/list', {}, accessToken);
    expect(list.data.result.tools.map((t: any) => t.name)).toEqual(['list_books', 'get_book']);
    const calls = [
      callTool('list_orders', { classId: BOOK_A }, accessToken),
      callTool('get_sales_report', { report: 'commissions' }, accessToken),
    ];
    (await Promise.all(calls)).forEach((res) => {
      expect(res.status).toBe(403);
      expect(res.headers['www-authenticate']).toContain('scope="sales:read"');
    });
    expect((await callRaw('list_books', {}, accessToken)).isError).toBeUndefined();
  });

  it('lists the sales tools as read-only, with object input schemas', async () => {
    const res = await rpc('tools/list', {}, tokenA);
    const { tools } = res.data.result;
    expect(tools.map((t: any) => t.name)).toEqual(['list_orders', 'get_sales_report']);
    tools.forEach((tool: any) => {
      expect(tool.description).toContain('Read-only');
      expect(tool.inputSchema.type).toBe('object');
      expect(tool.inputSchema).not.toHaveProperty('anyOf');
      expect(tool.inputSchema).not.toHaveProperty('oneOf');
    });
  });
});

describe('tool call audit record', () => {
  const base = () => ({
    logType: 'MCPToolCall',
    wallet: WALLET_A,
    grantId: grantIdA,
    clientId: 'https://client.example/meta.json',
    durationMs: expect.any(Number),
  });

  it('records a successful call with the class id, but no result', async () => {
    await call('list_orders', { classId: BOOK_A, limit: 5 });
    expect(publish).toHaveBeenCalledWith('misc', expect.anything(), expect.anything());
    expect(auditRecords()).toEqual([{
      ...base(),
      tool: 'list_orders',
      isError: false,
      outcome: 'success',
      argKeys: ['classId', 'limit'],
      unknownArgCount: 0,
      classId: BOOK_A,
    }]);
    expect(Object.keys(auditRecords()[0]).sort()).toEqual([...AUDIT_KEYS, 'classId'].sort());
    expectNoSecrets(auditRecords());
    expect(JSON.stringify(auditRecords())).not.toContain(tokenA);
  });

  it('counts unknown argument names without keeping them', async () => {
    await call('list_orders', { classId: BOOK_A, 'buyer@example.com': 1, [PAID_ID]: 2 });
    expect(auditRecords()).toEqual([expect.objectContaining({
      argKeys: ['classId'], unknownArgCount: 2,
    })]);
    expectNoSecrets(auditRecords());
    expect(JSON.stringify(auditRecords())).not.toContain(PAID_ID);
  });

  it('omits the class id for a tool without one', async () => {
    await call('get_sales_report', { report: 'commissions' });
    expect(Object.keys(auditRecords()[0]).sort()).toEqual([...AUDIT_KEYS].sort());
  });

  it.each([
    ['list_orders', { classId: BOOK_B }, 'CLASS_ID_NOT_FOUND'],
    ['list_orders', { classId: 'buyer@example.com' }, 'INVALID_ARGUMENTS'],
    ['get_sales_report', { report: 'commissions', wallet: WALLET_B }, 'INVALID_ARGUMENTS'],
  ])('records a failed %s call %j', async (tool, args, outcome) => {
    await toolError(tool, args);
    expect(auditRecords()).toEqual([expect.objectContaining({ tool, isError: true, outcome })]);
    expectNoSecrets(auditRecords());
    expect(JSON.stringify(auditRecords())).not.toContain(WALLET_B);
  });

  it('records a masked internal error', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(plusReport, 'getPlusReadingReportForWallet').mockRejectedValue(new Error('secret-error'));
    const res = await callTool('get_sales_report', { report: 'plus_reading' });
    expect(res.data.error.code).toBe(-32603);
    expect(auditRecords()).toEqual([expect.objectContaining({ isError: true, outcome: 'INTERNAL_ERROR' })]);
    expectNoSecrets(auditRecords());
  });

  it('records a scope refusal', async () => {
    const { accessToken } = await authorizeAs(WALLET_A, ['books:read']);
    await callTool('list_orders', { classId: BOOK_A }, accessToken);
    expect(auditRecords()).toEqual([expect.objectContaining({
      tool: 'list_orders', isError: true, outcome: 'INSUFFICIENT_SCOPE', classId: BOOK_A,
    })]);
  });

  it('records an unknown tool without its name', async () => {
    await callTool('buyer@example.com', {});
    expect(auditRecords()).toEqual([expect.objectContaining({
      tool: 'unknown', isError: true, outcome: 'TOOL_NOT_FOUND',
    })]);
    expectNoSecrets(auditRecords());
  });

  it.each([
    { name: 'list_orders', arguments: 'buyer@example.com' },
    { name: 'list_orders', arguments: [] },
    { name: 5 },
  ])('records a malformed call %j, which never reaches the tool', async (params) => {
    await rpc('tools/call', params, tokenA);
    expect(auditRecords()).toEqual([expect.objectContaining({
      isError: true, outcome: 'INVALID_REQUEST',
    })]);
    expectNoSecrets(auditRecords());
  });

  it('does not record other methods', async () => {
    await rpc('tools/list', {}, tokenA);
    expect(auditRecords()).toEqual([]);
  });

  it('does not fail the call when publishing fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    publish.mockRejectedValue(new Error('pubsub down'));
    expect((await call('list_orders', { classId: BOOK_A })).orders).toHaveLength(1);
    expect(log).toHaveBeenCalled();
  });
});
