import * as z from 'zod-v4';
import { filterNFTBookListingInfo } from '../../../ValidationHelper';
import { getTimestampNextKey, isNonNFTProduct, listLatestNFTBookInfo } from '../../likernft/book';
import { TIMESTAMP_CURSOR_MAX } from '../../likernft/book/schemas';
import { getOwnedBookInfo } from '../ownership';
import type { NFTBookListingInfo } from '../../../../types/book';
import type { McpTool } from '.';

const DEFAULT_LIMIT = 50;

// The owner view of the HTTP API, without collaborators, revenue split or shipping.
function toBookOutput(bookInfo: NFTBookListingInfo) {
  const {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    moderatorWallets, connectedWallets, pendingShipmentCount, ...book
  } = filterNFTBookListingInfo(bookInfo, true);
  return book;
}

export const listBooksTool: McpTool<{ limit?: number; cursor?: number }> = {
  name: 'list_books',
  description: 'List the books owned by the publisher who authorized this connection, newest first, '
    + 'including hidden and unlisted ones. Books where the publisher is only a collaborator are not '
    + 'included. Returns { books, nextCursor }: each book has its metadata, editions with prices '
    + 'in USD, stock and copies sold. Read-only. When nextCursor is not null, pass it as cursor to '
    + 'get the next page; a page may hold fewer books than limit and still have a next one.',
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
        .map(toBookOutput),
      // Cursor off the unfiltered page, so dropped listings do not end pagination early.
      nextCursor: getTimestampNextKey(bookInfos, limit),
    };
  },
};

export const getBookTool: McpTool<{ classId: string }> = {
  name: 'get_book',
  description: 'Get one book owned by the publisher who authorized this connection: its metadata, '
    + 'editions with prices in USD, stock, copies sold and approval status. Read-only. Books of '
    + 'other publishers, including those the publisher only collaborates on, are reported as '
    + 'CLASS_ID_NOT_FOUND.',
  scope: 'books:read',
  inputSchema: z.object({
    classId: z.string().max(100).regex(/^[a-zA-Z0-9]+$/)
      .describe('The class ID of the book, as returned by list_books.'),
  }),
  async handler(ctx, { classId }) {
    return toBookOutput(await getOwnedBookInfo(ctx, classId));
  },
};
