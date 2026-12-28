import * as z from 'zod-v4';
import { filterNFTBookListingInfo } from '../../../ValidationHelper';
import {
  getAuthorNameFromMetadata,
  getPublisherNameFromMetadata,
  getTimestampNextKey,
  isNonNFTProduct,
  listLatestNFTBookInfo,
} from '../../likernft/book';
import { TIMESTAMP_CURSOR_MAX } from '../../likernft/book/schemas';
import { ClassIdSchema, getOwnedBookInfo } from '../ownership';
import type { NFTBookListingInfo } from '../../../../types/book';
import type { McpTool } from '.';

const DEFAULT_LIMIT = 50;

// Allowlists, so a field added to the owner view is not forwarded to agents by default.
const SUMMARY_FIELDS = [
  'classId', 'canonicalUrl', 'name', 'isbn', 'stock', 'sold', 'isSoldOut', 'isHidden',
  'isPendingReview', 'approvalStatus', 'isApprovedForSale', 'isApprovedForIndexing',
  'isApprovedForAds', 'timestamp',
] as const;

const DETAIL_FIELDS = [
  ...SUMMARY_FIELDS,
  'id', 'productType', 'availableTerritories', 'maxQuantityPerOrder', 'likeClassId',
  'evmClassId', 'redirectClassId', 'chain', 'minPrice', 'pendingNFTCount', 'ownerWallet',
  'mustClaimToView', 'hideDownload', 'hideAudio', 'isAudioPlusReadingOnly', 'hideUpsell',
  'enableCustomMessagePage', 'tableOfContents', 'signedMessageText', 'enableSignatureImage',
  'recommendedClassIds', 'inLanguage', 'datePublished', 'alternativeHeadline', 'description',
  'descriptionFull', 'nameByLocale', 'descriptionByLocale', 'descriptionFullByLocale',
  'previewContent', 'descriptionSummary', 'promotionalImages', 'promotionalVideos',
  'reviewTitle', 'reviewURL', 'keywords', 'thumbnailUrl', 'productImageUrl', 'thumbnails',
  'author', 'usageInfo', 'publisher', 'genre', 'isAdultOnly', 'isLikerLandArt',
  'isPublicDomain', 'hasAIGeneratedContent', 'restrictedTerritories',
  'restrictedTerritoriesSetBy', 'plusPromoEnabled', 'plusPromoPeriod', 'isPlusReadingEnabled',
  'isPreviewEnabled', 'previewPercentage',
] as const;

const SUMMARY_PRICE_FIELDS = [
  'index', 'order', 'name', 'price', 'stock', 'sold', 'isSoldOut', 'isUnlisted',
] as const;

const DETAIL_PRICE_FIELDS = [
  ...SUMMARY_PRICE_FIELDS,
  'priceInDecimalByCurrency', 'description', 'isAutoDeliver', 'autoMemo', 'isAllowCustomPrice',
  'isTippingEnabled', 'plusPriceInDecimal', 'plusPriceInDecimalByCurrency',
] as const;

export function pick<T, K extends keyof T>(source: T, keys: readonly K[]): Pick<T, K> {
  return Object.fromEntries(keys.map((key) => [key, source[key]])) as Pick<T, K>;
}

// Contributors are reduced to their names, as their objects carry free text.
function toBookSummary(bookInfo: NFTBookListingInfo) {
  const book = filterNFTBookListingInfo(bookInfo, true);
  return {
    ...pick(book, SUMMARY_FIELDS),
    author: getAuthorNameFromMetadata(book.author) || undefined,
    publisher: getPublisherNameFromMetadata(book.publisher) || undefined,
    prices: book.prices.map((p) => pick(p, SUMMARY_PRICE_FIELDS)),
  };
}

function toBookDetail(bookInfo: NFTBookListingInfo) {
  const book = filterNFTBookListingInfo(bookInfo, true);
  return {
    ...pick(book, DETAIL_FIELDS),
    prices: book.prices.map((p) => pick(p, DETAIL_PRICE_FIELDS)),
  };
}

export const listBooksTool: McpTool<{ limit?: number; cursor?: number }> = {
  name: 'list_books',
  description: 'List the books owned by the publisher who authorized this connection, newest first, '
    + 'including hidden and unlisted ones. Books where the publisher is only a collaborator are not '
    + 'included. Returns { books, nextCursor }: each book is a summary with title, author, '
    + 'publisher, ISBN, status flags and editions with prices in USD, stock and copies sold. Call '
    + 'get_book for the full record, including descriptions and table of contents. Read-only. When '
    + 'nextCursor is not null, pass it as cursor to get the next page; a page may hold fewer books '
    + 'than limit and still have a next one.',
  scope: 'books:read',
  inputSchema: z.object({
    limit: z.number().int().min(1).max(100)
      .optional()
      .describe(`Maximum number of books in this page, default ${DEFAULT_LIMIT}.`),
    cursor: z.number().int().min(0).max(TIMESTAMP_CURSOR_MAX)
      .optional()
      .describe('The nextCursor of the previous page. Omit for the first page.'),
  }),
  async handler(ctx, { limit = DEFAULT_LIMIT, cursor }) {
    const bookInfos = await listLatestNFTBookInfo({
      ownerWallet: ctx.wallet, chain: 'base', limit, key: cursor,
    }) as NFTBookListingInfo[];
    return {
      books: bookInfos
        .filter((b) => !b.redirectClassId && !isNonNFTProduct(b))
        .map(toBookSummary),
      // Cursor off the unfiltered page, so dropped listings do not end pagination early.
      nextCursor: getTimestampNextKey(bookInfos, limit),
    };
  },
};

export const getBookTool: McpTool<{ classId: string }> = {
  name: 'get_book',
  description: 'Get the full record of one book owned by the publisher who authorized this '
    + 'connection: all metadata, descriptions, table of contents, editions with prices in USD, '
    + 'stock, copies sold and approval status. Read-only. Books of other publishers, including '
    + 'those the publisher only collaborates on, are reported as CLASS_ID_NOT_FOUND.',
  scope: 'books:read',
  inputSchema: z.object({
    classId: ClassIdSchema.describe('The class ID of the book, as returned by list_books.'),
  }),
  async handler(ctx, { classId }) {
    return toBookDetail(await getOwnedBookInfo(ctx, classId));
  },
};
