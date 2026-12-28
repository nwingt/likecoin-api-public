import {
  describe, it, expect, beforeEach, vi,
} from 'vitest';

import mockEVMAddress from './address';
import {
  authorizeAs, BOOK_TIMESTAMP, makeNFTBookStub, rpc,
} from './mcp-helpers';
import * as bookUtil from '../../src/util/api/likernft/book';
import { likeNFTBookCollection } from '../../src/util/firebase';
import { getOwnedBookInfo } from '../../src/util/api/mcp/ownership';

const WALLET_A = mockEVMAddress('a1');
const WALLET_B = mockEVMAddress('b2');
const BOOK_A = mockEVMAddress(0x70);
const BOOK_B = mockEVMAddress(0x71);
const BOOK_B_MOD = mockEVMAddress(0x72);
const BOOK_A_EXTRA = mockEVMAddress(0x73);
const MERCH_A = mockEVMAddress(0x74);
const BOOK_A_FULL = mockEVMAddress(0x76);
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

const LONG_TEXT_KEYS = [
  'description',
  'descriptionFull',
  'descriptionByLocale',
  'descriptionFullByLocale',
  'descriptionSummary',
  'tableOfContents',
  'previewContent',
];
const SUMMARY_KEYS = [
  'classId', 'canonicalUrl', 'name', 'author', 'publisher', 'isbn', 'prices', 'stock', 'sold',
  'isSoldOut', 'isHidden', 'isPendingReview', 'approvalStatus', 'isApprovedForSale',
  'isApprovedForIndexing', 'isApprovedForAds', 'timestamp',
];
const SUMMARY_PRICE_KEYS = [
  'index', 'order', 'name', 'price', 'stock', 'sold', 'isSoldOut', 'isUnlisted',
];
const DETAIL_KEYS = [
  ...SUMMARY_KEYS,
  'id', 'productType', 'availableTerritories', 'maxQuantityPerOrder', 'likeClassId',
  'evmClassId', 'redirectClassId', 'chain', 'minPrice', 'pendingNFTCount', 'ownerWallet',
  'mustClaimToView', 'hideDownload', 'hideAudio', 'isAudioPlusReadingOnly', 'hideUpsell',
  'enableCustomMessagePage', 'signedMessageText', 'enableSignatureImage', 'recommendedClassIds',
  'inLanguage', 'datePublished', 'alternativeHeadline', 'nameByLocale', 'promotionalImages',
  'promotionalVideos', 'reviewTitle', 'reviewURL', 'keywords', 'thumbnailUrl', 'productImageUrl',
  'thumbnails', 'usageInfo', 'genre', 'isAdultOnly', 'isLikerLandArt', 'isPublicDomain',
  'hasAIGeneratedContent', 'restrictedTerritories', 'restrictedTerritoriesSetBy',
  'plusPromoEnabled', 'plusPromoPeriod', 'isPlusReadingEnabled', 'isPreviewEnabled',
  'previewPercentage', ...LONG_TEXT_KEYS,
];
const DETAIL_PRICE_KEYS = [
  ...SUMMARY_PRICE_KEYS,
  'priceInDecimalByCurrency', 'description', 'isAutoDeliver', 'autoMemo', 'isAllowCustomPrice',
  'isTippingEnabled', 'plusPriceInDecimal', 'plusPriceInDecimalByCurrency',
];

// Every stored field set, so the exact key assertions cover each one.
const FULL_LISTING = {
  name: 'Full Book',
  productType: 'book',
  availableTerritories: ['HK'],
  maxQuantityPerOrder: 1,
  likeClassId: 'likenft1abc',
  evmClassId: BOOK_A,
  redirectClassId: BOOK_B,
  minPriceInDecimal: 500,
  pendingNFTCount: 1,
  mustClaimToView: true,
  hideDownload: true,
  hideAudio: true,
  isAudioPlusReadingOnly: true,
  hideUpsell: true,
  enableCustomMessagePage: true,
  tableOfContents: 'Contents',
  signedMessageText: 'Signed',
  enableSignatureImage: true,
  recommendedClassIds: [BOOK_B],
  inLanguage: 'zh',
  datePublished: '2026-01-01',
  alternativeHeadline: 'Subtitle',
  description: 'Long description',
  descriptionFull: 'Longer description',
  nameByLocale: { en: 'Full Book' },
  descriptionByLocale: { en: 'Long description' },
  descriptionFullByLocale: { en: 'Longer description' },
  previewContent: 'Preview',
  descriptionSummary: 'Summary',
  promotionalImages: ['https://example.com/1.png'],
  promotionalVideos: ['https://example.com/1.mp4'],
  reviewTitle: 'Review',
  reviewURL: 'https://example.com/review',
  keywords: ['keyword'],
  thumbnailUrl: 'https://example.com/cover.png',
  author: { name: 'Author', description: 'Long author biography' },
  publisher: 'Publisher',
  usageInfo: 'https://example.com/licence',
  isbn: '9780000000000',
  genre: 'Fiction',
  isHidden: false,
  isPendingReview: false,
  isAdultOnly: false,
  isLikerLandArt: false,
  isPublicDomain: false,
  hasAIGeneratedContent: false,
  restrictedTerritories: ['CN'],
  restrictedTerritoriesSetBy: 'publisher',
  approvalStatus: 'approved',
  plusPromoEnabled: true,
  plusPromoPeriod: 'month',
  isPlusReadingEnabled: true,
  isPreviewEnabled: true,
  previewPercentage: 10,
  prices: [{
    name: { en: 'Edition' },
    description: { en: 'Edition description' },
    priceInDecimal: 500,
    priceInDecimalByCurrency: { hkd: 3900 },
    stock: 3,
    sold: 2,
    isAutoDeliver: true,
    isUnlisted: false,
    autoMemo: 'Thanks',
    isAllowCustomPrice: false,
    plusPriceInDecimal: 400,
    plusPriceInDecimalByCurrency: { hkd: 3100 },
    stripeProductId: 'prod_secret',
    stripePriceId: 'price_secret',
  }],
};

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
    pendingShipmentCount: 1,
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

  it('returns a summary of exactly the listed fields, without long text', async () => {
    await makeBookWithSecrets(BOOK_A_FULL, {
      ownerWallet: WALLET_A, ...FULL_LISTING, redirectClassId: '',
    });
    const { books: [, book] } = await call('list_books', {});
    expect(Object.keys(book).sort()).toEqual([...SUMMARY_KEYS].sort());
    expect(Object.keys(book.prices[0]).sort()).toEqual([...SUMMARY_PRICE_KEYS].sort());
    expect(book).toMatchObject({
      classId: BOOK_A_FULL, author: 'Author', publisher: 'Publisher', sold: 2, stock: 3,
    });
    LONG_TEXT_KEYS.forEach((key) => expect(book).not.toHaveProperty(key));
    expect(JSON.stringify(book)).not.toContain('Long');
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
  it('returns an owned book with exactly the allowed fields', async () => {
    await makeBookWithSecrets(BOOK_A_FULL, { ownerWallet: WALLET_A, ...FULL_LISTING });
    const book = await call('get_book', { classId: BOOK_A_FULL });
    expect(Object.keys(book).sort()).toEqual([...DETAIL_KEYS].sort());
    expect(Object.keys(book.prices[0]).sort()).toEqual([...DETAIL_PRICE_KEYS].sort());
    expect(book).toMatchObject({ classId: BOOK_A_FULL, descriptionFull: 'Longer description', sold: 2 });
    EXCLUDED_KEYS.forEach((key) => expect(book).not.toHaveProperty(key));
    expect(JSON.stringify(book)).not.toContain('_secret');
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

describe('getOwnedBookInfo', () => {
  it.each(['a/b', '', 'a'.repeat(101)])('rejects the malformed id %j without a read', async (classId) => {
    const read = vi.spyOn(likeNFTBookCollection, 'doc');
    const ctx = {
      grantId: 'g', clientId: 'c', wallet: WALLET_A, scopes: [],
    };
    await expect(getOwnedBookInfo(ctx, classId)).rejects.toThrow('CLASS_ID_NOT_FOUND');
    expect(read).not.toHaveBeenCalled();
    read.mockRestore();
  });
});

describe('book tool scopes', () => {
  it('neither lists nor runs the tools for a grant without books:read', async () => {
    const { accessToken } = await authorizeAs(WALLET_A, ['sales:read']);
    const list = await rpc('tools/list', {}, accessToken);
    expect(list.data.result.tools.map((t: any) => t.name))
      .toEqual(['list_orders', 'get_sales_report']);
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
