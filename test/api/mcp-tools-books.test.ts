import {
  describe, it, expect, beforeEach, vi,
} from 'vitest';

import mockEVMAddress from './address';
import {
  authorizeAs, BOOK_TIMESTAMP, makeNFTBookStub, rpc,
} from './mcp-helpers';
import * as bookUtil from '../../src/util/api/likernft/book';

const WALLET_A = mockEVMAddress('a1');
const WALLET_B = mockEVMAddress('b2');
const BOOK_A = mockEVMAddress(0x70);
const BOOK_B = mockEVMAddress(0x71);
const BOOK_B_MOD = mockEVMAddress(0x72);
const BOOK_A_EXTRA = mockEVMAddress(0x73);
const MERCH_A = mockEVMAddress(0x74);
const UNKNOWN_ID = mockEVMAddress(0x1);
const EXCLUDED_KEYS = [
  'moderatorWallets',
  'connectedWallets',
  'notificationEmails',
  'pendingShipmentCount',
  'aiReview',
  'platformCommissionRatio',
  'channelCommissionRatio',
];

let tokenA: string;

async function callRaw(name: string, args: Record<string, unknown>, token = tokenA) {
  const res = await rpc('tools/call', { name, arguments: args }, token);
  expect(res.status).toBe(200);
  return res.data.result;
}

async function call(name: string, args: Record<string, unknown>, token = tokenA) {
  const result = await callRaw(name, args, token);
  expect(result.isError).toBeUndefined();
  return JSON.parse(result.content[0].text);
}

async function listIds(args: Record<string, unknown> = {}, token = tokenA) {
  const { books } = await call('list_books', args, token);
  return books.map((b: any) => b.classId);
}

async function getBookError(classId: string, token = tokenA) {
  const result = await callRaw('get_book', { classId }, token);
  expect(result.isError).toBe(true);
  return result.content[0].text;
}

function makeBookWithSecrets(classId: string, overrides: Record<string, unknown>) {
  return makeNFTBookStub(classId, {
    chain: 'base',
    prices: [{
      priceInDecimal: 500, stock: 3, sold: 2, stripePriceId: 'price_secret',
    }],
    moderatorWallets: [mockEVMAddress('c3')],
    connectedWallets: { [mockEVMAddress('c3')]: 10 },
    notificationEmails: ['someone@example.com'],
    aiReview: { reason: 'internal' },
    platformCommissionRatio: 0.1,
    channelCommissionRatio: 0.2,
    ...overrides,
  });
}

beforeEach(async () => {
  await makeBookWithSecrets(BOOK_A, { ownerWallet: WALLET_A, name: 'Book A' });
  await makeBookWithSecrets(BOOK_B, { ownerWallet: WALLET_B });
  await makeBookWithSecrets(BOOK_B_MOD, { ownerWallet: WALLET_B, moderatorWallets: [WALLET_A] });
  tokenA = (await authorizeAs(WALLET_A)).accessToken;
});

describe('list_books', () => {
  it('only lists the books owned by the authorizing publisher', async () => {
    expect(await listIds()).toEqual([BOOK_A]);
    const tokenB = (await authorizeAs(WALLET_B)).accessToken;
    expect(await listIds({}, tokenB)).toEqual([BOOK_B, BOOK_B_MOD]);
  });

  it('cannot be widened by extra arguments', async () => {
    expect(await listIds({ ownerWallet: WALLET_B, wallet: WALLET_B })).toEqual([BOOK_A]);
  });

  it('includes hidden and unlisted books, but not redirected ones or merch', async () => {
    await makeBookWithSecrets(BOOK_A_EXTRA, {
      ownerWallet: WALLET_A,
      isHidden: true,
      prices: [{ priceInDecimal: 500, isUnlisted: true }],
    });
    await makeBookWithSecrets(mockEVMAddress(0x75), {
      ownerWallet: WALLET_A, redirectClassId: BOOK_A,
    });
    await makeBookWithSecrets(MERCH_A, { ownerWallet: WALLET_A, productType: 'merch' });
    expect(await listIds()).toEqual([BOOK_A, BOOK_A_EXTRA]);
  });

  it('returns owner figures without the excluded fields', async () => {
    const { books: [book] } = await call('list_books', {});
    expect(book).toMatchObject({ classId: BOOK_A, sold: 2, stock: 3 });
    EXCLUDED_KEYS.forEach((key) => expect(book).not.toHaveProperty(key));
    expect(JSON.stringify(book)).not.toContain('price_secret');
  });

  it('pages with a cursor taken from the last book of a full page', async () => {
    expect(await call('list_books', {})).toHaveProperty('nextCursor', null);
    const { nextCursor } = await call('list_books', { limit: 1 });
    expect(nextCursor).toBe(BOOK_TIMESTAMP);
    // The stub ignores ordering and cursors, so check what the query is asked for.
    const query = vi.spyOn(bookUtil, 'listLatestNFTBookInfo');
    await call('list_books', { limit: 1, cursor: nextCursor });
    expect(query).toHaveBeenCalledWith({
      ownerWallet: WALLET_A, chain: 'base', limit: 1, key: BOOK_TIMESTAMP,
    });
    query.mockRestore();
  });

  it.each([
    { limit: 101 },
    { limit: 0 },
    { cursor: 'abc' },
    { cursor: 1e18 },
  ])('rejects invalid input %j', async (args) => {
    const result = await callRaw('list_books', args);
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('INVALID_ARGUMENTS');
  });
});

describe('get_book', () => {
  it('returns an owned book without the excluded fields', async () => {
    const book = await call('get_book', { classId: BOOK_A });
    expect(book).toMatchObject({ classId: BOOK_A, name: 'Book A', sold: 2 });
    expect(book.prices).toHaveLength(1);
    EXCLUDED_KEYS.forEach((key) => expect(book).not.toHaveProperty(key));
    expect(JSON.stringify(book)).not.toContain('price_secret');
  });

  it('accepts a class id in any letter case', async () => {
    const classId = mockEVMAddress('abc');
    await makeBookWithSecrets(classId, { ownerWallet: WALLET_A });
    const book = await call('get_book', { classId: `0x${classId.slice(2).toUpperCase()}` });
    expect(book.classId).toBe(classId);
  });

  it('answers for books of others as for a nonexistent one, even as a collaborator', async () => {
    await makeBookWithSecrets(MERCH_A, { ownerWallet: WALLET_A, productType: 'merch' });
    const notFound = await getBookError(UNKNOWN_ID);
    expect(notFound).toBe('CLASS_ID_NOT_FOUND');
    expect(await getBookError(BOOK_B)).toBe(notFound);
    expect(await getBookError(BOOK_B_MOD)).toBe(notFound);
    expect(await getBookError(MERCH_A)).toBe(notFound);
  });

  it.each([
    {},
    { classId: '' },
    { classId: `${BOOK_A}/transactions/x` },
  ])('rejects invalid input %j', async (args) => {
    const result = await callRaw('get_book', args);
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('INVALID_ARGUMENTS');
  });
});

describe('book tool scopes', () => {
  it('neither lists nor runs the tools for a grant without books:read', async () => {
    const { accessToken } = await authorizeAs(WALLET_A, ['sales:read']);
    const list = await rpc('tools/list', {}, accessToken);
    expect(list.data.result.tools).toEqual([]);
    const calls = [
      { name: 'list_books', arguments: {} },
      { name: 'get_book', arguments: { classId: BOOK_A } },
    ];
    await Promise.all(calls.map(async (params) => {
      const res = await rpc('tools/call', params, accessToken);
      expect(res.status).toBe(403);
      expect(res.headers['www-authenticate']).toContain('scope="books:read"');
      expect(JSON.stringify(res.data)).not.toContain('Book A');
    }));
  });

  it('lists both tools as read-only and limited to own books', async () => {
    const res = await rpc('tools/list', {}, tokenA);
    const tools = res.data.result.tools.filter((t: any) => ['list_books', 'get_book'].includes(t.name));
    expect(tools).toHaveLength(2);
    tools.forEach((tool: any) => {
      expect(tool.description).toContain('Read-only');
      Object.values(tool.inputSchema.properties).forEach((p: any) => {
        expect(p.description).toBeTruthy();
      });
    });
  });
});
