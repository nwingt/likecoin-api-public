import * as z from 'zod-v4';
import { ValidationError } from '../../../ValidationError';
import { filterBookPurchaseData } from '../../../ValidationHelper';
import { likeNFTBookCollection } from '../../../firebase';
import { COMMISSIONS_LIST_LIMIT, listBookCommissions } from '../../likernft/book/report';
import { PeriodIdSchema } from '../../plus/schemas';
import { getPlusReadingReportForWallet } from '../../plus/report';
import { getOrderRef } from '../orderRef';
import { ClassIdSchema, getOwnedBookInfo } from '../ownership';
import pick from './pick';
import type { BookPurchaseCommissionFiltered, BookPurchaseData } from '../../../../types/book';
import type { McpTool } from '.';

const DEFAULT_LIMIT = 20;
const PAYOUTS_LIMIT = 250;

const PAYOUT_FIELDS = [
  'periodId', 'classId', 'amountCents', 'currency', 'status', 'readingTimeMs', 'ttsTimeMs',
  'updatedAt',
] as const;

const PAYOUT_SUMMARY_FIELDS = [
  'totalCents', 'paidCents', 'pendingCents', 'periodCount', 'bookCount',
] as const;

// Built field by field, as orders carry the buyer's personal and payment data.
function toOrder(id: string, classId: string, data: BookPurchaseData) {
  const order = filterBookPurchaseData(data);
  const { originalPriceInDecimal, quantity = 1 } = order;
  // Early orders only stored the dollar price.
  const priceInCents = order.priceInDecimal
    ?? (order.price === undefined ? undefined : Math.round(order.price * 100));
  return {
    orderRef: getOrderRef(id),
    timestamp: order.timestamp,
    classId,
    priceIndex: order.priceIndex,
    priceName: order.priceName,
    quantity,
    priceUsd: priceInCents === undefined ? undefined : priceInCents / 100,
    originalPriceUsd: originalPriceInDecimal === undefined
      ? undefined
      : originalPriceInDecimal / 100,
    totalPriceUsd: priceInCents === undefined ? undefined : (priceInCents * quantity) / 100,
    currency: 'usd',
    status: order.status,
    isGift: !!order.giftInfo,
    hasCoupon: !!order.coupon,
  };
}

export const listOrdersTool: McpTool<{ classId: string; limit?: number; cursor?: string }> = {
  name: 'list_orders',
  description: 'List the paid orders of one book owned by the publisher who authorized this '
    + 'connection, newest first. Returns { orders, nextCursor }: each order has orderRef (a '
    + 'reference also found on commission rows of get_sales_report), timestamp (UTC milliseconds '
    + 'since the Unix epoch), edition, quantity, priceUsd per copy and totalPriceUsd (both in US '
    + 'dollars, not cents), status, and whether it was a gift or used a coupon. Buyer details are '
    + 'not included. Read-only. When nextCursor is not null, pass it as cursor to get the next '
    + 'page.',
  scope: 'sales:read',
  inputSchema: z.object({
    classId: ClassIdSchema.describe('The class ID of the book, as returned by list_books.'),
    limit: z.number().int().min(1).max(100)
      .optional()
      .describe(`Maximum number of orders in this page, default ${DEFAULT_LIMIT}.`),
    cursor: z.string().max(100)
      .optional()
      .describe('The nextCursor of the previous page. Omit for the first page.'),
  }),
  async handler(ctx, { classId: inputClassId, limit = DEFAULT_LIMIT, cursor }) {
    const { classId } = await getOwnedBookInfo(ctx, inputClassId);
    const query = await likeNFTBookCollection.doc(classId).collection('transactions')
      .where('isPaid', '==', true)
      .get();
    // Sorted here, as ordering in the query would need a composite index.
    const docs = query.docs
      .map((doc) => ({ id: doc.id, data: doc.data() as BookPurchaseData }))
      .sort((a, b) => (
        (b.data.timestamp?.toMillis() ?? 0) - (a.data.timestamp?.toMillis() ?? 0)
        || a.id.localeCompare(b.id)
      ));
    let start = 0;
    if (cursor !== undefined) {
      start = docs.findIndex((d) => getOrderRef(d.id) === cursor) + 1;
      if (!start) throw new ValidationError('INVALID_CURSOR');
    }
    const page = docs.slice(start, start + limit);
    return {
      orders: page.map(({ id, data }) => toOrder(id, classId, data)),
      nextCursor: start + limit < docs.length ? getOrderRef(page[page.length - 1].id) : null,
    };
  },
};

// Payment, transfer and account ids, other wallets and buyer details are left out.
function toCommission(wallet: string, c: BookPurchaseCommissionFiltered) {
  // Unknown without an owner, or with a like1 one left from before a wallet migration.
  const isOwnerKnown = !!c.ownerWallet && !c.ownerWallet.startsWith('like1');
  return {
    orderRef: c.paymentId ? getOrderRef(c.paymentId) : undefined,
    isOwnBook: isOwnerKnown ? c.ownerWallet === wallet : undefined,
    type: c.type,
    classId: c.classId,
    priceIndex: c.priceIndex,
    collectionId: c.collectionId,
    amountCents: c.amount,
    amountTotalCents: c.amountTotal,
    stripeFeeCents: c.stripeFeeAmount,
    currency: c.currency,
    timestamp: c.timestamp,
  };
}

async function getCommissionsReport(wallet: string) {
  const { commissions } = await listBookCommissions(wallet);
  return {
    commissions: commissions.map((c) => toCommission(wallet, c)),
    hasMore: commissions.length >= COMMISSIONS_LIST_LIMIT,
  };
}

async function getPlusReadingReport(wallet: string, periodId?: string) {
  const { payouts, summary } = await getPlusReadingReportForWallet(wallet, { periodId });
  return {
    payouts: payouts.slice(0, PAYOUTS_LIMIT).map((p) => ({
      ...pick(p, PAYOUT_FIELDS),
      readRateUsdPerMin: p.readRatePerMin,
      ttsRateUsdPerMin: p.ttsRatePerMin,
    })),
    summary: pick(summary, PAYOUT_SUMMARY_FIELDS),
    hasMore: payouts.length > PAYOUTS_LIMIT,
  };
}

// A flat object rather than a union, as some clients reject a union at the schema root.
const SalesReportInputSchema = z.strictObject({
  report: z.enum(['commissions', 'plus_reading']).describe(
    'commissions: earnings from book sales. plus_reading: revenue share from Plus library reading.',
  ),
  period: z.string()
    .refine((id) => PeriodIdSchema.safeParse(id).success, 'INVALID_PERIOD_ID')
    .optional()
    .describe('Only for plus_reading: one period as YYYY-MM or YYYY-MM-DD. Omit for all.'),
}).refine(
  ({ report, period }) => report === 'plus_reading' || period === undefined,
  { message: 'period only applies to plus_reading', path: ['period'] },
);

export const getSalesReportTool: McpTool<z.infer<typeof SalesReportInputSchema>> = {
  name: 'get_sales_report',
  description: 'Get a sales report of the publisher who authorized this connection. All '
    + 'amounts ending in Cents are US cents (divide by 100 for dollars), rates ending in '
    + 'UsdPerMin are US dollars per minute, currency is usd, and timestamp and updatedAt are UTC '
    + 'milliseconds since the Unix epoch.\n'
    + `report=commissions returns { commissions, hasMore }: the ${COMMISSIONS_LIST_LIMIT} newest `
    + 'commission rows from book sales, and hasMore=true when older rows may be left out. '
    + 'amountCents is this publisher\'s own earning, and the only field to sum for the '
    + 'publisher\'s earnings. amountTotalCents is the buyer\'s payment for that sale line, and '
    + 'stripeFeeCents the fee on it; both repeat across the rows of the same line, so to total '
    + 'gross sales, first de-duplicate by orderRef, classId and priceIndex together (one order '
    + 'can hold several books). orderRef matches list_orders. Rows with isOwnBook=false are earnings from books owned by others, as sales '
    + 'channel or revenue-share party, and their amountTotalCents is not this publisher\'s '
    + 'sale; when isOwnBook is absent it is unknown.\n'
    + 'report=plus_reading returns { payouts, summary, hasMore }: the revenue share from Plus '
    + 'library reading, which may include books owned by others. amountCents and the Cents '
    + `totals of summary are this publisher's own share. payouts lists at most the ${PAYOUTS_LIMIT} `
    + 'newest entries while summary covers all of them; when hasMore=true, pass period to see '
    + 'older ones.\n'
    + 'Read-only.',
  scope: 'sales:read',
  inputSchema: SalesReportInputSchema,
  async handler(ctx, { report, period }) {
    return report === 'commissions'
      ? getCommissionsReport(ctx.wallet)
      : getPlusReadingReport(ctx.wallet, period);
  },
};
